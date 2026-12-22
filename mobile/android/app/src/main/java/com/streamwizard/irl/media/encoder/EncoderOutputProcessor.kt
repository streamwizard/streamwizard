package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.AnnexB
import com.streamwizard.irl.media.CaptureTimestampMapper
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import java.nio.ByteBuffer

/** `MediaCodec.BUFFER_FLAG_*` values (stable platform constants, duplicated for JVM tests). */
object BufferFlags {
    const val KEY_FRAME = 1
    const val CODEC_CONFIG = 2
    const val END_OF_STREAM = 4
    const val PARTIAL_FRAME = 8
}

/**
 * Turns encoder output buffers into [EncodedFrame]s that follow the payload rules (§4.4):
 *
 * - Every frame is Annex B. Length-prefixed output is converted; anything else is dropped and
 *   counted in [malformedBuffers].
 * - The `BUFFER_FLAG_CODEC_CONFIG` buffer (parameter sets) is cached, not emitted on its own.
 *   It is emitted as a [FrameType.CONFIG] frame right before every keyframe, and before the
 *   next frame whenever it changed, with that frame's capture timestamp.
 * - Parameter sets an encoder puts in-band in a keyframe update the cache too.
 * - Partial buffers (`BUFFER_FLAG_PARTIAL_FRAME`) are joined into one access unit.
 *
 * Not thread-safe: call from the encoder's callback thread only. Output frames own their bytes
 * (direct buffers), so the codec buffer can be released right after [process] returns.
 */
class EncoderOutputProcessor(
    private val codec: VideoCodec,
    private val timestamps: CaptureTimestampMapper,
) {
    private var config: ByteBuffer? = null
    private var configPending = false
    private var partial: ByteArray? = null
    private var lastPtsUs = Long.MIN_VALUE

    var malformedBuffers = 0L
        private set

    /** Keyframes that arrived before any parameter sets. */
    var keyframesWithoutConfig = 0L
        private set

    /** Frames whose timestamp did not increase (would mean reordering / B-frames). */
    var nonIncreasingTimestamps = 0L
        private set

    var lengthPrefixedConverted = 0L
        private set

    /** The current parameter sets (Annex B), if any. */
    fun currentConfig(): ByteArray? = config?.let { ByteArray(it.remaining()).also { a -> it.duplicate().get(a) } }

    /** Processes one output buffer ([data] from position to limit) and returns 0..2 frames. */
    fun process(data: ByteBuffer, flags: Int, presentationTimeUs: Long): List<EncodedFrame> {
        if (data.remaining() == 0) return emptyList()

        if (flags and BufferFlags.PARTIAL_FRAME != 0) {
            partial = (partial ?: ByteArray(0)) + data.toArray()
            return emptyList()
        }
        val whole = partial?.let { ByteBuffer.wrap(it + data.toArray()) } ?: data
        partial = null

        val annexB = normalize(whole) ?: run {
            malformedBuffers++
            return emptyList()
        }

        if (flags and BufferFlags.CODEC_CONFIG != 0) {
            updateConfig(annexB)
            return emptyList()
        }

        val isKey = flags and BufferFlags.KEY_FRAME != 0 || AnnexB.containsRandomAccess(codec, annexB)
        if (isKey) {
            AnnexB.parameterSets(codec, annexB)?.let { updateConfig(ByteBuffer.wrap(it)) }
        }

        if (lastPtsUs != Long.MIN_VALUE && presentationTimeUs <= lastPtsUs) nonIncreasingTimestamps++
        lastPtsUs = presentationTimeUs
        val ts = timestamps.toCaptureUs(presentationTimeUs)

        val out = ArrayList<EncodedFrame>(2)
        val cfg = config
        if (cfg != null && (isKey || configPending)) {
            out += EncodedFrame(FrameType.CONFIG, codec, ts, cfg.duplicate())
            configPending = false
        } else if (cfg == null && isKey) {
            keyframesWithoutConfig++
        }
        out += EncodedFrame(if (isKey) FrameType.KEY else FrameType.DELTA, codec, ts, annexB.toDirect())
        return out
    }

    private fun updateConfig(sets: ByteBuffer) {
        val current = config
        if (current != null && current == sets) return
        config = sets.toDirect()
        configPending = true
    }

    /** The buffer itself when already Annex B, a converted copy when length-prefixed, else null. */
    private fun normalize(buf: ByteBuffer): ByteBuffer? = when (AnnexB.classify(buf)) {
        AnnexB.Format.ANNEX_B -> buf
        AnnexB.Format.LENGTH_PREFIXED -> {
            lengthPrefixedConverted++
            AnnexB.lengthPrefixedToAnnexB(buf)?.let(ByteBuffer::wrap)
        }
        AnnexB.Format.INVALID -> null
    }
}

private fun ByteBuffer.toArray(): ByteArray = ByteArray(remaining()).also { duplicate().get(it) }

/** A direct, read-only copy of [this] (position to limit). */
private fun ByteBuffer.toDirect(): ByteBuffer {
    val copy = ByteBuffer.allocateDirect(remaining())
    PipePowerCounters.add(PipeCount.DIRECT_ALLOCS)
    copy.put(duplicate())
    copy.flip()
    return copy.asReadOnlyBuffer()
}
