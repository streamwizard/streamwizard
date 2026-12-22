package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.encoder.BufferFlags
import java.nio.ByteBuffer
import kotlin.math.roundToLong

/**
 * Turns AAC encoder output into [EncodedFrame]s that follow the payload rules (§4.4):
 *
 * - The `BUFFER_FLAG_CODEC_CONFIG` buffer (or the output format's `csd-0`, see [onConfig]) is
 *   the AudioSpecificConfig. It is emitted as an [FrameType.AUDIO_CONFIG] frame before the first
 *   access unit and again whenever it changes. Until the encoder provides one, [fallbackConfig]
 *   (built from the configured rate and channels) is used.
 * - Every other buffer is one raw AAC access unit ([FrameType.AUDIO]). An ADTS header, should an
 *   encoder add one, is stripped.
 *
 * **Timestamps.** The encoder's own output pts are not used for capture time: encoders count
 * samples from their first input, so they would lose the drift correction of [AudioTimestamper].
 * Instead every PCM buffer fed to the encoder is recorded with [onInput] (first frame index and
 * capture timestamp), and access unit `k` (in output order) presents input frame
 * `k * 1024 - encoderDelay`: the encoder delay (priming plus look-ahead, measured per encoder by
 * [AacDelayCalibration]) is the number of samples by which decoded output trails the input. Its
 * capture time is interpolated from the recorded input buffers. Without the correction audio would
 * play `encoderDelay / rate` late (about 43 ms for 2048 samples at 48 kHz). The first access
 * units present priming samples from before capture started, so their timestamps lie before the
 * first PCM buffer.
 *
 * Frame indices count the encoder's **input**, not the frames read from the microphone: a PCM
 * buffer dropped before the encoder ([PcmHandoff]) is never recorded, the next one continues the
 * index with its own (later) timestamp, and the access units after it carry that later time. The
 * output then has a hole of the dropped duration, and the timestamps stay right on both sides.
 *
 * [encoderPtsMinusCaptureUs] tracks the encoder pts minus the timestamp we assign. It should stay
 * constant (about `encoderDelay / rate` for an encoder that passes input pts through), which checks
 * that the mapping matches what was fed.
 *
 * Not thread-safe: call from the encoder thread only.
 */
class AacOutputProcessor(
    private val sampleRate: Int,
    private val encoderDelaySamples: Int,
    private val fallbackConfig: AudioSpecificConfig,
    private val inputHistory: Int = 512,
) {
    private val usPerFrame = 1_000_000.0 / sampleRate

    // Ring of recent input buffers: first frame index and its capture timestamp.
    private val inFrame = LongArray(inputHistory)
    private val inTs = LongArray(inputHistory)
    private var inCount = 0L

    private var asc: ByteArray? = null
    private var ascPending = true
    private var accessUnits = 0L
    private var lastTsUs = Long.MIN_VALUE

    /** True when the encoder supplied the AudioSpecificConfig (false: built from the settings). */
    var configFromEncoder = false
        private set

    var adtsStripped = 0L
        private set
    var invalidConfigs = 0L
        private set
    var nonIncreasingTimestamps = 0L
        private set

    /** Encoder pts minus assigned capture timestamp: first and min/max seen, µs. */
    var encoderPtsMinusCaptureUs: Long? = null
        private set
    var encoderPtsSpreadUs = 0L
        private set
    private var ptsDiffMin = Long.MAX_VALUE
    private var ptsDiffMax = Long.MIN_VALUE

    /** The AudioSpecificConfig in use. */
    val config: AudioSpecificConfig get() = asc?.let(AudioSpecificConfig::parse) ?: fallbackConfig

    /**
     * Records a PCM buffer fed to the encoder: the index of its first frame in the encoder's input
     * (frames fed before it) and the capture timestamp of that frame.
     */
    fun onInput(firstFrame: Long, captureTsUs: Long) {
        val i = (inCount % inputHistory).toInt()
        inFrame[i] = firstFrame
        inTs[i] = captureTsUs
        inCount++
    }

    /** A config from the output format (`csd-0`), for encoders without a CODEC_CONFIG buffer. */
    fun onConfig(bytes: ByteArray) {
        if (AudioSpecificConfig.parse(bytes) == null) {
            invalidConfigs++
            return
        }
        if (asc?.contentEquals(bytes) == true) return
        asc = bytes.copyOf()
        configFromEncoder = true
        ascPending = true
    }

    /** Processes one output buffer ([data] from position to limit); returns 0..2 frames. */
    fun process(data: ByteBuffer, flags: Int, presentationTimeUs: Long): List<EncodedFrame> {
        if (data.remaining() == 0) return emptyList()
        val bytes = ByteArray(data.remaining()).also { data.duplicate().get(it) }
        if (flags and BufferFlags.CODEC_CONFIG != 0) {
            onConfig(bytes)
            return emptyList()
        }
        val payload = adtsPayloadOffset(bytes)?.let {
            adtsStripped++
            bytes.copyOfRange(it, bytes.size)
        } ?: bytes

        var ts = captureTsOfFrame(accessUnits * AAC_FRAME_SAMPLES - encoderDelaySamples)
        accessUnits++
        if (lastTsUs != Long.MIN_VALUE && ts <= lastTsUs) {
            nonIncreasingTimestamps++
            ts = lastTsUs + 1
        }
        lastTsUs = ts
        trackPts(presentationTimeUs - ts)

        val out = ArrayList<EncodedFrame>(2)
        if (ascPending) {
            val cfg = asc ?: fallbackConfig.toBytes()
            out += EncodedFrame(FrameType.AUDIO_CONFIG, AudioCodec.AAC_LC, ts, direct(cfg))
            ascPending = false
        }
        out += EncodedFrame(FrameType.AUDIO, AudioCodec.AAC_LC, ts, direct(payload))
        return out
    }

    val accessUnitCount: Long get() = accessUnits

    private fun trackPts(diff: Long) {
        if (encoderPtsMinusCaptureUs == null) encoderPtsMinusCaptureUs = diff
        if (diff < ptsDiffMin) ptsDiffMin = diff
        if (diff > ptsDiffMax) ptsDiffMax = diff
        encoderPtsSpreadUs = ptsDiffMax - ptsDiffMin
    }

    /**
     * Capture time of input frame [frame], interpolated within the recorded input buffer that
     * contains it, or extrapolated from the nearest one (priming frames before the first buffer).
     */
    internal fun captureTsOfFrame(frame: Long): Long {
        check(inCount > 0) { "no input recorded" }
        val newest = inCount - 1
        val oldest = maxOf(0L, inCount - inputHistory)
        // Newest record with first frame <= frame (records are in frame order).
        var idx = newest
        while (idx > oldest && inFrame[(idx % inputHistory).toInt()] > frame) idx--
        val i = (idx % inputHistory).toInt()
        return inTs[i] + ((frame - inFrame[i]) * usPerFrame).roundToLong()
    }

    private fun direct(bytes: ByteArray): ByteBuffer =
        ByteBuffer.allocateDirect(bytes.size).put(bytes).also { it.flip() }.asReadOnlyBuffer()
}
