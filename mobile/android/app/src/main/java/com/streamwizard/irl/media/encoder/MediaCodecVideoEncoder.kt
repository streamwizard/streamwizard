package com.streamwizard.irl.media.encoder

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.CaptureTimestampMapper
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import com.streamwizard.irl.power.PipePowerReadout
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * A MediaCodec video encoder with a Surface input, in async callback mode on its own
 * HandlerThread. Output goes through [EncoderOutputProcessor] to [sink].
 *
 * [setBitrate] and [requestKeyframe] are thread-safe and work while encoding: they are posted
 * to the codec thread, which also delivers the output, so they never race a stop. Bitrate changes
 * go through a [BitrateSetter] (SWIRL-38): equal values are no-ops, a burst coalesces to the
 * newest value, and only `setParameters` is called (in CBR and in the VBR fallback alike), never a
 * reconfigure. Each applied change is logged with its capture-clock time, and a [BitrateReaction]
 * logs how long the output took to follow a change of 10 % or more. In CBR the codec is set
 * to the target times an [UndershootCorrection] gain (SWIRL-304), re-set when the gain moves; its
 * state moves only when `setParameters` took the value. VBR gets the target as it is.
 */
class MediaCodecVideoEncoder(
    private val encoderName: String,
    private val requested: EncoderSettings,
    private val timestamps: CaptureTimestampMapper,
    private val sink: EncodedFrameSink,
    private val createCodec: () -> MediaCodec = { MediaCodec.createByCodecName(encoderName) },
    private val onError: (String) -> Unit,
) {
    private val thread = HandlerThread("swirl-video-encoder").apply { start() }
    private val handler = Handler(thread.looper)
    private val processor = EncoderOutputProcessor(requested.codec, timestamps)
    private val stopped = AtomicBoolean(false)
    private var codec: MediaCodec? = null
    private var inputSurface: Surface? = null

    @Volatile
    private var running = false

    /** The settings the codec accepted (set by [start]). */
    @Volatile
    var applied: EncoderSettings? = null
        private set

    /** Codec thread only: the last info-level bitrate line. */
    private var lastBitrateInfoUs: Long? = null
    private val reaction = BitrateReaction()

    /** Set by [start] in CBR only (VBR output follows the scene, not the setting). */
    @Volatile
    private var undershoot: UndershootCorrection? = null

    private val bitrate = BitrateSetter(
        initialBps = requested.bitrateBps,
        post = { handler.post(it) },
        apply = ::applyBitrate,
        clockUs = CaptureClock::nowUs,
        onApplied = ::bitrateApplied,
    )

    /** The bitrate the codec has now (set on the codec thread). */
    val targetBitrateBps: Int get() = bitrate.appliedBps

    /** The latest bitrate asked for ([setBitrate]); the codec has it once its task ran. */
    val requestedBitrateBps: Int get() = bitrate.requestedBps

    /** Capture clock now minus the capture timestamp of the latest output frame. */
    @Volatile
    var lastCaptureToOutputUs: Long? = null
        private set

    @Volatile
    var outputFormatDescription: String? = null
        private set

    val malformedBuffers get() = processor.malformedBuffers
    val nonIncreasingTimestamps get() = processor.nonIncreasingTimestamps
    val keyframesWithoutConfig get() = processor.keyframesWithoutConfig
    val lengthPrefixedConverted get() = processor.lengthPrefixedConverted

    /**
     * Creates, configures and starts the codec and returns its input surface. Tries the requested
     * settings, then without an explicit profile, then VBR. Throws if none is accepted.
     */
    fun start(): Surface {
        val codec = createCodec()
        this.codec = codec
        val attempts = buildList {
            add(requested)
            add(requested.withoutProfile())
            if (requested.bitrateMode == BitrateMode.CBR) add(requested.withoutProfile().copy(bitrateMode = BitrateMode.VBR))
        }.distinct()
        var lastError: Exception? = null
        for (settings in attempts) {
            try {
                codec.setCallback(callback, handler)
                codec.configure(encoderMediaFormat(settings, Build.VERSION.SDK_INT), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                applied = settings
                break
            } catch (e: IllegalArgumentException) {
                lastError = e
            } catch (e: IllegalStateException) {
                lastError = e // includes MediaCodec.CodecException
            }
            Log.w(TAG, "configure rejected $settings (${lastError?.javaClass?.simpleName})")
            codec.reset()
        }
        if (applied == null) {
            release()
            stopped.set(true)
            thread.quitSafely()
            throw IllegalStateException("Encoder $encoderName rejected every configuration", lastError)
        }
        undershoot = applied?.takeIf { it.bitrateMode == BitrateMode.CBR }?.let { UndershootCorrection(it.bitrateBps) }
        val surface = codec.createInputSurface()
        inputSurface = surface
        codec.start()
        running = true
        Log.i(TAG, "started $encoderName with $applied")
        applied?.let { a -> PipePowerReadout.encoderConfigured { encoderConfigLine(encoderName, a, codec) } }
        return surface
    }

    /** Thread-safe, returns at once; see [BitrateSetter]. */
    fun setBitrate(bps: Int) {
        require(bps > 0)
        bitrate.set(bps)
    }

    /** Codec thread: the target [bps]. */
    private fun applyBitrate(bps: Int): Boolean {
        val u = undershoot ?: return setCodecBitrate(bps)
        if (!setCodecBitrate(u.codecBpsFor(bps))) return false
        u.retargeted(bps)
        return true
    }

    /** Codec thread. Works in CBR and in VBR (the fallback when CBR is unsupported). */
    private fun setCodecBitrate(bps: Int): Boolean {
        val c = codec ?: return false
        if (!running) return false
        return runCatching {
            c.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bps) })
            PipePowerCounters.add(PipeCount.BITRATE_SETS)
        }.onFailure { Log.w(TAG, "setBitrate($bps) failed", it) }.isSuccess
    }

    /**
     * Codec thread. The capture-clock time in this line is when `setParameters` returned; frames
     * carry capture timestamps on the same clock, so the encoder's reaction can be read against
     * the output (and the "bitrate reaction" line does that on the phone).
     */
    private fun bitrateApplied(a: BitrateSetter.Applied) {
        val line = "bitrate ${a.fromBps} -> ${a.toBps} bps at capture clock ${a.appliedAtUs} us" +
            " (asked at ${a.requestedAtUs} us, coalesced ${a.coalesced}, codec ${undershoot?.codecBps ?: a.toBps})"
        if (bitrateChangeIsInfo(a.fromBps, a.toBps, a.appliedAtUs, lastBitrateInfoUs)) {
            lastBitrateInfoUs = a.appliedAtUs
            Log.i(TAG, line)
        } else {
            Log.d(TAG, line)
        }
        if (abs(a.toBps.toLong() - a.fromBps) * 10 >= a.fromBps) reaction.arm(a.fromBps, a.toBps, a.appliedAtUs)
    }

    fun requestKeyframe() {
        handler.post {
            val c = codec ?: return@post
            if (!running) return@post
            runCatching {
                c.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
                PipePowerCounters.add(PipeCount.KEYFRAME_REQUESTS)
                Log.i(TAG, "keyframe requested at capture clock ${CaptureClock.nowUs()} us")
            }.onFailure { Log.w(TAG, "requestKeyframe failed", it) }
        }
    }

    /** Stops and releases the codec and its thread. Idempotent; blocks up to 2 s. */
    fun stop() {
        if (!stopped.compareAndSet(false, true)) return
        val done = CountDownLatch(1)
        handler.post {
            running = false
            release()
            done.countDown()
        }
        if (!done.await(2, TimeUnit.SECONDS)) Log.w(TAG, "encoder stop timed out")
        thread.quitSafely()
    }

    private fun release() {
        codec?.let { c ->
            runCatching { c.stop() }
            runCatching { c.release() }
        }
        codec = null
        inputSurface?.release()
        inputSurface = null
    }

    /** The codec's callbacks, on the codec thread; a test calls it. */
    internal val callback = object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) = Unit // Surface input

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            if (!running) return
            val frames: List<EncodedFrame> = try {
                val buf = codec.getOutputBuffer(index)
                if (buf == null || info.size <= 0) {
                    emptyList()
                } else {
                    buf.limit(info.offset + info.size)
                    buf.position(info.offset)
                    processor.process(buf, info.flags, info.presentationTimeUs)
                }
            } catch (e: IllegalStateException) {
                // The codec failed while callbacks were still queued: a fault to restart from, not a crash.
                Log.e(TAG, "encoder output not readable", e)
                running = false
                onError("Encoder error: ${e.javaClass.simpleName}")
                return
            } finally {
                runCatching { codec.releaseOutputBuffer(index, false) }
            }
            for (frame in frames) {
                if (frame.type != FrameType.CONFIG) {
                    val latencyUs = CaptureClock.nowUs() - frame.captureTsUs
                    lastCaptureToOutputUs = latencyUs
                    PipePowerCounters.videoFrame(frame.size, latencyUs, timestamps.domain)
                }
                reaction.onFrame(frame.type, frame.captureTsUs, frame.size)?.let { Log.i(TAG, it) }
                undershoot?.let { c ->
                    val u = c.onFrame(frame.type, frame.captureTsUs, frame.size) ?: return@let
                    if (u.changed && setCodecBitrate(u.codecBps)) {
                        c.applied(u)
                        Log.i(TAG, u.line())
                    } else {
                        Log.d(TAG, u.line())
                    }
                }
                try {
                    sink.onFrame(frame)
                } catch (e: RuntimeException) {
                    Log.e(TAG, "sink failed", e)
                }
            }
        }

        override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) {
            Log.e(TAG, "encoder error ${e.diagnosticInfo}", e)
            onError("Encoder error: ${e.diagnosticInfo}")
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            outputFormatDescription = buildString {
                append(format.getString(MediaFormat.KEY_MIME))
                append(' ').append(format.getInteger(MediaFormat.KEY_WIDTH))
                append('x').append(format.getInteger(MediaFormat.KEY_HEIGHT))
            }
            Log.i(TAG, "output format: $outputFormatDescription")
        }
    }

    private companion object {
        const val TAG = "SwirlVideoEncoder"
    }
}
