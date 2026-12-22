package com.streamwizard.irl.media.audio

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.RollingRate
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Whether the AAC encoder should exist (SWIRL-383): set on the control thread, followed by the
 * encoder thread ([AacEncoderLoop]), which [onChange] wakes at once.
 */
internal class EncodingSwitch(on: Boolean) {
    private val lock = Any()

    @Volatile var wanted = on
        private set

    /** When it was last switched on from off (clock µs); null when it has been on since the start. */
    @Volatile var onSinceUs: Long? = null
        private set

    /** Called after every [set], outside the lock (the encoder loop posts itself a look at the switch). */
    @Volatile var onChange: Runnable? = null

    fun set(on: Boolean, nowUs: Long) {
        synchronized(lock) {
            if (on && !wanted) onSinceUs = nowUs
            wanted = on
        }
        onChange?.run()
    }

    /**
     * The newest sign of live audio for the health check ([MicrophoneAacEncoder.lastAudioUs]):
     * on since the start, the newest encoded frame ([lastFrameUs]) as before SWIRL-383; off, the
     * newest mic read ([lastReadUs], 0 = none yet); on after a switch, its first frame after the
     * switch, until then the switch time plus [SWITCH_ON_GRACE_US], so a slow codec start gets the
     * same start grace as a new mic run.
     */
    fun newestUs(lastReadUs: Long, lastFrameUs: Long?): Long? {
        if (!wanted) return lastReadUs.takeIf { it != 0L } ?: lastFrameUs
        val since = onSinceUs ?: return lastFrameUs
        return if (lastFrameUs != null && lastFrameUs >= since) lastFrameUs else since + SWITCH_ON_GRACE_US
    }

    companion object {
        /** `MediaWatchdog.AUDIO_START_GRACE_US - AUDIO_STALL_US` (checked by a test): the start grace after a switch on. */
        const val SWITCH_ON_GRACE_US = 4_000_000L
    }
}

/**
 * The AAC encoder of [MicrophoneAacEncoder] on the `swirl-aac` [looper] (a HandlerThread):
 * takes stamped PCM from [handoff], encodes it and emits the output through
 * [AacOutputProcessor] to [sink].
 *
 * Thread model (SWIRL-480): the MediaCodec runs in async mode with its [callback] on this looper,
 * so a frame costs only the `queueInputBuffer` and `releaseOutputBuffer` round trips to the
 * codec's own looper. Free input buffers wait in [freeIdx]; PCM arrives through
 * [PcmHandoff.onPublish] (a preallocated wake posted at most once at a time, the capture thread
 * never waits); a switch through [EncodingSwitch.onChange]; housekeeping every [PUBLISH_US].
 *
 * SWIRL-383: the MediaCodec exists only while [switch] is on, and only this looper creates and
 * releases it. On: a new codec and processor (input frame count from 0), stale queued PCM
 * dropped, then [AudioCapturePump.handOff] on; the processor's first output is a fresh
 * `AUDIO_CONFIG`. Off: hand-off off, codec released, queued PCM dropped.
 *
 * Any exception on the looper ends the loop through [fail] once and releases the codec; its owner
 * quits the thread after [stop]. Callbacks of a codec already released or replaced are ignored.
 */
internal class AacEncoderLoop(
    private val encoderName: String,
    private val aacFormat: MediaFormat,
    private val format: PcmFormat,
    private val delaySamples: Int,
    private val handoff: PcmHandoff,
    private val pump: AudioCapturePump,
    private val sink: EncodedFrameSink,
    private val switch: EncodingSwitch,
    private val active: () -> Boolean,
    private val fail: (String, Throwable) -> Unit,
    private val publish: ((MicrophoneAacEncoder.Snapshot) -> MicrophoneAacEncoder.Snapshot) -> Unit,
    private val looper: Looper,
    private val mute: MicMute? = null,
    private val overlayMix: OverlayStreamMix? = null,
    private val micDelay: MicDelayControl? = null,
    /** Android 10+: the system silences this client (a binder call: here, not on the capture thread). */
    private val silencedCheck: (() -> Boolean)? = null,
    private val createCodec: () -> MediaCodec = { MediaCodec.createByCodecName(encoderName) },
) {
    private val fallbackAsc = AudioSpecificConfig.aacLc(format.sampleRate, format.channels)!!
    private val handler = Handler(looper)
    private val rate = RollingRate()
    private var codec: MediaCodec? = null
    private var processor = newProcessor() // replaced at every codec start; keeps its stats while off
    private var framesFed = 0L // frames given to the current codec (dropped chunks are not counted)
    private var freeIdx = IntArray(16) // input buffers the codec gave us, not yet filled
    private var freeCount = 0
    private var current: PcmChunk? = null // a chunk partly fed (one input buffer smaller than the chunk)
    private var offsetFrames = 0L // frames of [current] already fed
    private var stallSinceUs = 0L // PCM waiting without an input buffer since then (0 = not)
    private var started = false // [start]: no PCM fed (no frames out) and no switch followed before it
    private var ended = false
    private var frames = 0L
    private var bytes = 0L
    private var lastFrameTsUs: Long? = null
    private var captureToOutputUs: Long? = null
    private var silenced = false
    private var lastSilenceCheckUs = 0L
    private var lastDropped = 0L
    private var lastOverruns = 0L

    private val wakePending = AtomicBoolean(false)
    private val pcmWake = Runnable { wakePending.set(false); guarded { feedQueued() } }
    private val follow = Runnable { guarded { if (started) followSwitch() } }
    private val onSwitch = Runnable { handler.post(follow) }
    private val tick = object : Runnable {
        override fun run() = guarded {
            if (!active()) {
                shutdown()
            } else {
                followSwitch()
                housekeeping(CaptureClock.nowUs())
                handler.postDelayed(this, PUBLISH_US / 1_000)
            }
        }
    }

    init {
        handoff.onPublish = Runnable { if (wakePending.compareAndSet(false, true)) handler.post(pcmWake) }
        switch.onChange = onSwitch
    }

    val encoding: Boolean get() = codec != null

    /**
     * Capture thread, before the mic starts (a run that encodes from the start, as before
     * SWIRL-383): the codec now, on the looper, so no audio is lost and a failure throws here and
     * fails the start.
     */
    fun startNow() {
        if (Looper.myLooper() == looper) return startCodec()
        val task = FutureTask { startCodec() }
        check(handler.post(task)) { "AAC encoder thread not running" }
        try {
            task.get()
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    /** Starts feeding PCM, following the switch and the housekeeping (stats, silence check, stall check). */
    fun start() {
        handler.post {
            started = true
            guarded { feedQueued() }
            tick.run() // follows the switch
        }
    }

    /** Any thread: no more wakes; the looper releases the codec. Quit the looper after this. */
    fun stop() {
        handoff.onPublish = null
        if (switch.onChange === onSwitch) switch.onChange = null // the switch outlives this run
        handler.post { shutdown() }
    }

    private fun shutdown() {
        ended = true
        handler.removeCallbacks(tick)
        releaseCodec()
    }

    private inline fun guarded(block: () -> Unit) {
        if (ended) return
        try {
            block()
        } catch (e: Exception) {
            ended = true
            fail("Audio encoder failed: ${e.javaClass.simpleName}: ${e.message}", e)
            releaseCodec()
        }
    }

    private fun followSwitch() {
        val want = switch.wanted
        if (want && codec == null) startCodec() else if (!want && codec != null) stopCodec()
    }

    private fun releaseCodec() {
        pump.handOff = false
        codec?.let { c ->
            runCatching { c.stop() }
            runCatching { c.release() }
        }
        codec = null
        freeCount = 0
        current?.let { handoff.recycle(it) }
        current = null
        stallSinceUs = 0
    }

    private fun newProcessor() = AacOutputProcessor(format.sampleRate, delaySamples, fallbackAsc)

    private fun startCodec() {
        val t0 = System.nanoTime()
        val c = createCodec()
        codec = c // before configure: a failure still releases it
        processor = newProcessor()
        framesFed = 0
        c.setCallback(callback, handler)
        c.configure(aacFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        c.start()
        dropQueued() // PCM from before the switch (a step of the capture thread in flight at the last switch-off)
        pump.handOff = true
        Log.i(TAG, "AAC encoder on: $encoderName started in ${(System.nanoTime() - t0) / 1_000_000} ms")
    }

    private fun stopCodec() {
        releaseCodec()
        dropQueued()
        Log.i(TAG, "AAC encoder off (meter only)")
    }

    private fun dropQueued() {
        while (true) handoff.recycle(handoff.take() ?: return)
    }

    /** Feeds queued PCM while both a free input buffer and PCM exist; a partly fed chunk waits for the next buffer. */
    private fun feedQueued() {
        val c = codec ?: return
        if (!started) return
        var fed = false
        while (freeCount > 0) {
            val chunk = current ?: (handoff.take() ?: break).also { beginChunk(it) }
            val idx = freeIdx[--freeCount]
            val input = c.getInputBuffer(idx)!!
            input.clear()
            val pcm = chunk.data
            val end = pcm.limit()
            val n = minOf(input.remaining(), pcm.remaining()) / format.bytesPerFrame * format.bytesPerFrame
            check(n > 0) { "AAC encoder input buffer smaller than one frame" }
            pcm.limit(pcm.position() + n)
            input.put(pcm)
            pcm.limit(end)
            val pts = chunk.captureTsUs + offsetFrames * 1_000_000 / format.sampleRate
            c.queueInputBuffer(idx, 0, n, pts, 0)
            offsetFrames += n / format.bytesPerFrame
            fed = true
            if (!pcm.hasRemaining()) {
                framesFed += chunk.frames
                current = null
                handoff.recycle(chunk)
            }
        }
        val waiting = freeCount == 0 && (current != null || handoff.queued > 0)
        stallSinceUs = if (!waiting) 0 else if (fed || stallSinceUs == 0L) CaptureClock.nowUs() else stallSinceUs
    }

    private fun beginChunk(chunk: PcmChunk) {
        current = chunk
        offsetFrames = 0
        processor.onInput(framesFed, chunk.captureTsUs)
        // Muted: zeros through the same encoder, same timestamps (no gap, no A/V shift).
        mute?.apply(chunk)
        // Overlay sound (SWIRL-363): after the mute (a muted mic still carries alerts) and the capture-thread meters.
        overlayMix?.mixInto(chunk, format.sampleRate)
        chunk.data.limit(chunk.frames * format.bytesPerFrame)
        chunk.data.position(0)
    }

    private fun emit(c: MediaCodec, idx: Int, info: MediaCodec.BufferInfo) {
        val out: List<EncodedFrame> = try {
            val buf = c.getOutputBuffer(idx)
            if (buf == null || info.size <= 0) {
                emptyList()
            } else {
                buf.limit(info.offset + info.size)
                buf.position(info.offset)
                processor.process(buf, info.flags, info.presentationTimeUs)
            }
        } finally {
            c.releaseOutputBuffer(idx, false)
        }
        for (frame in out) {
            if (frame.type == FrameType.AUDIO) {
                frames++
                PipePowerCounters.add(PipeCount.AUDIO_FRAMES)
                bytes += frame.size
                rate.add(frame.captureTsUs, frame.size)
                lastFrameTsUs = frame.captureTsUs
                captureToOutputUs = CaptureClock.nowUs() - frame.captureTsUs
            }
            try {
                sink.onFrame(frame)
            } catch (e: RuntimeException) {
                Log.e(TAG, "sink failed", e)
            }
        }
    }

    /** On [looper]; each ignores a codec that is no longer the current one (released at a switch). */
    internal val callback = object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) = guarded {
            if (codec !== this@AacEncoderLoop.codec) return@guarded
            if (freeCount == freeIdx.size) freeIdx = freeIdx.copyOf(freeCount * 2) // a codec with more buffers: once
            freeIdx[freeCount++] = index
            feedQueued()
        }

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) = guarded {
            if (codec === this@AacEncoderLoop.codec) emit(codec, index, info)
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) = guarded {
            if (codec !== this@AacEncoderLoop.codec) return@guarded
            Log.i(TAG, "AAC output format: $format")
            format.getByteBuffer("csd-0")?.let { b -> processor.onConfig(ByteArray(b.remaining()).also { b.duplicate().get(it) }) }
        }

        override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) = guarded {
            if (codec === this@AacEncoderLoop.codec) throw e
        }
    }

    private fun housekeeping(nowUs: Long) {
        check(stallSinceUs == 0L || nowUs - stallSinceUs < INPUT_STALL_LIMIT_US) { "AAC encoder takes no input" }
        // Ticks may come a ms early (postDelayed is whole ms on another clock): allow one tick's slack.
        if (silencedCheck != null && nowUs - lastSilenceCheckUs >= SILENCE_CHECK_US - PUBLISH_US / 2) {
            lastSilenceCheckUs = nowUs
            val now = silencedCheck.invoke()
            if (now != silenced) Log.w(TAG, if (now) "microphone silenced by the system (in use by another app?)" else "microphone no longer silenced")
            silenced = now
        }
        // The setting of the current mic may have been edited on the stream test screen.
        micDelay?.recheck()
        val dropped = pump.droppedChunks
        if (dropped != lastDropped) {
            Log.w(TAG, "audio: dropped ${dropped - lastDropped} PCM chunks (encoder behind), $dropped in total")
            lastDropped = dropped
        }
        val overruns = pump.overruns
        if (overruns != lastOverruns) {
            Log.w(TAG, "audio: AudioRecord overruns $overruns (${pump.overrunLostUs / 1_000} ms lost in total)")
            lastOverruns = overruns
        }
        val p = processor
        publish {
            it.copy(
                measuredBitrateBps = rate.bitrateBps,
                framesPerSecond = rate.fps,
                frames = frames,
                bytes = bytes,
                timestampPath = pump.path,
                anchorsAccepted = pump.anchorsAccepted,
                anchorsRejected = pump.anchorsRejected,
                timestampSteps = pump.steps,
                timestampsClamped = pump.clamped,
                driftPpm = pump.driftPpm.takeIf { !it.isNaN() },
                lastErrorUs = pump.lastErrorUs,
                inputLatencyUs = pump.inputLatencyUs.takeIf { it != Long.MIN_VALUE },
                encoderPtsMinusCaptureUs = p.encoderPtsMinusCaptureUs,
                encoderPtsSpreadUs = p.encoderPtsSpreadUs,
                captureToOutputUs = captureToOutputUs,
                lastFrameTsUs = lastFrameTsUs,
                silenced = silenced,
                configFromEncoder = p.configFromEncoder,
                nonIncreasingTimestamps = p.nonIncreasingTimestamps,
                overruns = overruns,
                overrunLostUs = pump.overrunLostUs,
                droppedChunks = dropped,
                pcmQueueMax = handoff.maxQueued,
                routeChanges = pump.routeChanges,
                micDelayUs = pump.micDelayUs,
                micDelayDroppedChunks = pump.micDelayDroppedChunks,
            )
        }
    }

    companion object {
        private const val TAG = "SwirlAudio"
        private const val INPUT_STALL_LIMIT_US = 2_000_000L
        private const val SILENCE_CHECK_US = 1_000_000L

        /** Housekeeping period: stats published, mic delay rechecked, input stall checked (silence: each 1 s). */
        const val PUBLISH_US = 250_000L
    }
}
