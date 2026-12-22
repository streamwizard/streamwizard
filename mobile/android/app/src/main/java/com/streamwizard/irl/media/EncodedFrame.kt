package com.streamwizard.irl.media

import java.nio.ByteBuffer

/** A codec of one elementary stream: [VideoCodec] or [AudioCodec]. */
sealed interface StreamCodec {
    val mime: String
    val label: String
}

/** Video codecs the app encodes (architecture §3.4). */
enum class VideoCodec(override val mime: String, val fileExtension: String, override val label: String) : StreamCodec {
    HEVC("video/hevc", "hevc", "HEVC"),
    H264("video/avc", "h264", "H.264"),
}

/** Audio codecs the app encodes (architecture §3.4). */
enum class AudioCodec(override val mime: String, override val label: String) : StreamCodec {
    AAC_LC("audio/mp4a-latm", "AAC-LC"),
}

/**
 * Frame types as they go on the wire (§4.4 `frame_type`, `protocol::FrameType`):
 *
 * - [KEY] and [DELTA]: one Annex B video access unit each;
 * - [CONFIG]: the video parameter sets in Annex B (HEVC VPS+SPS+PPS, H.264 SPS+PPS);
 * - [AUDIO]: one raw AAC-LC access unit (1024 samples), no ADTS header;
 * - [AUDIO_CONFIG]: the AudioSpecificConfig (ISO 14496-3).
 */
enum class FrameType(val wireValue: Int, val isAudio: Boolean) {
    KEY(1, false),
    DELTA(2, false),
    CONFIG(3, false),
    AUDIO(4, true),
    AUDIO_CONFIG(5, true),
    ;

    val isVideo: Boolean get() = !isAudio

    /** A video picture (not parameter sets). */
    val isPicture: Boolean get() = this == KEY || this == DELTA

    companion object {
        fun fromWire(value: Int): FrameType? = entries.firstOrNull { it.wireValue == value }
    }
}

/**
 * One encoded frame (video or audio) on the phone-wide capture clock ([CaptureClock],
 * CLOCK_BOOTTIME µs). For video it is the sensor timestamp of the picture, for audio the capture
 * time of the first sample the access unit presents (architecture §3.4).
 *
 * The bytes live in a direct [ByteBuffer] so the Rust/JNI sink (SWIRL-18) can read them without
 * another copy. The content is immutable and shared by every sink: each reader takes its own
 * view with [data].
 */
class EncodedFrame(
    val type: FrameType,
    val codec: StreamCodec,
    val captureTsUs: Long,
    bytes: ByteBuffer,
) {
    init {
        require(type.isAudio == (codec is AudioCodec)) { "$type frame with codec $codec" }
    }

    private val content: ByteBuffer = bytes.slice().asReadOnlyBuffer()

    val size: Int get() = content.remaining()

    /** A fresh read-only view (position 0, limit [size]) of the frame bytes. */
    fun data(): ByteBuffer = content.duplicate()

    fun toByteArray(): ByteArray = ByteArray(size).also { data().get(it) }

    /** The same bytes with another capture timestamp (a repeated config frame). */
    fun restamped(captureTsUs: Long) = EncodedFrame(type, codec, captureTsUs, content)

    override fun toString() = "EncodedFrame($type, $codec, ts=$captureTsUs, $size B)"
}

/**
 * Receives encoded frames. Called on the producer's thread and must not block long. Each producer
 * (video encoder, audio encoder) delivers its own frames in capture order; frames of different
 * producers interleave in arrival order, see [CaptureOrderMerger].
 */
fun interface EncodedFrameSink {
    fun onFrame(frame: EncodedFrame)
}

/** Static description of one encoded video stream, for sinks that need it up front (MP4). */
data class VideoStreamInfo(
    val codec: VideoCodec,
    val width: Int,
    val height: Int,
    val frameRate: Int,
)

/** Static description of one encoded audio stream. */
data class AudioStreamInfo(
    val codec: AudioCodec,
    val sampleRate: Int,
    val channels: Int,
    val bitrateBps: Int,
)
