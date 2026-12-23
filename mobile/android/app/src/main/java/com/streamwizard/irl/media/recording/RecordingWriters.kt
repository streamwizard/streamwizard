package com.streamwizard.irl.media.recording

import android.media.MediaCodec
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import com.streamwizard.irl.media.AnnexB
import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.VideoStreamInfo
import com.streamwizard.irl.media.audio.AudioSpecificConfig
import java.io.BufferedOutputStream
import java.io.BufferedWriter
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/** Raw AAC access units as an ADTS stream (header from the newest AUDIO_CONFIG). */
internal class AdtsWriter(file: File) {
    private val out = BufferedOutputStream(FileOutputStream(file), 64 * 1024)
    private var config: AudioSpecificConfig? = null

    fun write(frame: EncodedFrame) {
        when (frame.type) {
            FrameType.AUDIO_CONFIG -> AudioSpecificConfig.parse(frame.toByteArray())?.let { config = it }
            FrameType.AUDIO -> {
                val cfg = config ?: return
                val header = cfg.adtsHeader(frame.size) ?: return
                out.write(header)
                out.write(frame.toByteArray())
            }
            else -> Unit
        }
    }

    fun close() = out.close()
}

/**
 * Where one MP4 goes: [open] makes its muxer (on the recorder thread, at the first samples),
 * [finish] runs after the muxer is released, with whether the file is complete (playable); it
 * throws when a complete file could not be saved. A
 * plain [file], or a pending MediaStore video that [finish] publishes or deletes (SWIRL-122).
 */
class Mp4Output(val name: String, val open: () -> MediaMuxer, val finish: (complete: Boolean) -> Unit = {}) {
    companion object {
        fun file(file: File) = Mp4Output(file.name, { MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4) })
    }
}

/**
 * MP4 via MediaMuxer with a video and (if expected) an audio track. The video format comes from
 * the first CONFIG frame (HEVC: all parameter sets in `csd-0`; H.264: SPS in `csd-0`, PPS in
 * `csd-1`), the audio format from the first AUDIO_CONFIG (`csd-0` = AudioSpecificConfig).
 * MediaMuxer needs every track before it starts, so samples are held until both formats are
 * known; if the audio config does not come within [audioWaitUs] of video, the file is video only.
 *
 * Both tracks use the first video config's capture timestamp as time 0, so their relative timing
 * is the capture timing (MediaMuxer writes the later start of a track as an edit list).
 */
internal class Mp4Writer(
    private val out: Mp4Output,
    private val info: VideoStreamInfo,
    private val expectAudio: Boolean,
    private val audioWaitUs: Long = 2_000_000,
) {
    val name: String get() = out.name
    private var muxer: MediaMuxer? = null
    private var videoTrack = -1
    private var audioTrack = -1
    private var videoFormat: MediaFormat? = null
    private var audioFormat: MediaFormat? = null
    private var videoConfig: EncodedFrame? = null
    private var audioConfig: EncodedFrame? = null
    private var baseTsUs: Long? = null
    private val pending = ArrayList<EncodedFrame>()
    private var samples = 0L
    private var lastAudioPtsUs = Long.MIN_VALUE

    val hasAudio: Boolean get() = audioTrack >= 0

    /** Its file was opened; false: too short for a part (no samples or no audio config yet). */
    var opened = false
        private set

    fun write(frame: EncodedFrame) {
        when (frame.type) {
            FrameType.CONFIG -> {
                val first = videoConfig
                if (first == null) {
                    videoConfig = frame
                    videoFormat = videoFormatOf(frame)
                    baseTsUs = frame.captureTsUs
                } else if (first.data() != frame.data()) {
                    Log.w(TAG, "parameter sets changed mid-recording; video.mp4 keeps the first ones")
                }
            }
            FrameType.AUDIO_CONFIG -> {
                val first = audioConfig
                if (first == null) {
                    audioFormat = audioFormatOf(frame)
                    audioConfig = frame
                } else if (first.data() != frame.data()) {
                    Log.w(TAG, "audio config changed mid-recording; video.mp4 keeps the first one")
                }
            }
            FrameType.KEY, FrameType.DELTA, FrameType.AUDIO -> {
                if (muxer != null) writeSample(frame) else pending += frame
            }
        }
        if (muxer == null) tryStart()
    }

    private fun tryStart() {
        val vf = videoFormat ?: return
        val base = baseTsUs ?: return
        if (expectAudio && audioFormat == null) {
            val newestVideo = pending.lastOrNull { it.type.isVideo }?.captureTsUs ?: return
            if (newestVideo - base < audioWaitUs) return
            Log.w(TAG, "no audio config within ${audioWaitUs / 1000} ms; $name is video only")
        }
        // Kept before the tracks are added, so a failure below still reaches close() and out.finish.
        val m = out.open().also { muxer = it }
        opened = true
        videoTrack = m.addTrack(vf)
        audioFormat?.let { audioTrack = m.addTrack(it) }
        m.start()
        pending.forEach(::writeSample)
        pending.clear()
    }

    private fun writeSample(frame: EncodedFrame) {
        val m = muxer ?: return
        val base = baseTsUs ?: return
        val bufferInfo = MediaCodec.BufferInfo()
        if (frame.type == FrameType.AUDIO) {
            if (audioTrack < 0) return
            var pts = frame.captureTsUs - base
            if (pts < 0) return
            if (pts <= lastAudioPtsUs) pts = lastAudioPtsUs + 1
            lastAudioPtsUs = pts
            bufferInfo.set(0, frame.size, pts, MediaCodec.BUFFER_FLAG_KEY_FRAME)
            m.writeSampleData(audioTrack, frame.data(), bufferInfo)
        } else {
            bufferInfo.set(0, frame.size, frame.captureTsUs - base, if (frame.type == FrameType.KEY) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
            m.writeSampleData(videoTrack, frame.data(), bufferInfo)
        }
        samples++
    }

    private fun videoFormatOf(cfg: EncodedFrame): MediaFormat =
        MediaFormat.createVideoFormat(info.codec.mime, info.width, info.height).apply {
            setInteger(MediaFormat.KEY_FRAME_RATE, info.frameRate)
            when (info.codec) {
                VideoCodec.HEVC -> setByteBuffer("csd-0", copyOf(cfg.data()))
                VideoCodec.H264 -> {
                    val nals = AnnexB.splitWithStartCodes(cfg.data())
                    fun ofType(t: Int) = nals.firstOrNull { (it[4].toInt() and 0x1f) == t }
                    ofType(7)?.let { setByteBuffer("csd-0", ByteBuffer.wrap(it)) }
                    ofType(8)?.let { setByteBuffer("csd-1", ByteBuffer.wrap(it)) }
                }
            }
        }

    private fun audioFormatOf(cfg: EncodedFrame): MediaFormat? {
        val asc = AudioSpecificConfig.parse(cfg.toByteArray()) ?: return null.also { Log.w(TAG, "unusable audio config") }
        return MediaFormat.createAudioFormat(AudioCodec.AAC_LC.mime, asc.sampleRate, asc.channelConfig).apply {
            setByteBuffer("csd-0", copyOf(cfg.data()))
        }
    }

    /** Returns an error message if the file could not be finalized or saved. */
    fun close(): String? {
        val m = muxer ?: return if (pending.isNotEmpty()) "$name was never started (no config)" else null
        muxer = null
        var complete = false
        var failed: String? = null
        try {
            if (samples > 0) {
                m.stop()
                complete = true
            }
        } catch (e: RuntimeException) {
            Log.e(TAG, "muxer stop failed", e)
            failed = "$name could not be finalized"
        }
        runCatching { m.release() }
        try {
            out.finish(complete)
        } catch (e: Exception) {
            Log.e(TAG, "$name could not be saved", e)
            if (failed == null) failed = "$name could not be saved"
        }
        return failed
    }

    private fun copyOf(buf: ByteBuffer): ByteBuffer = ByteBuffer.allocate(buf.remaining()).put(buf).also { it.flip() }

    private companion object {
        const val TAG = "SwirlMp4"
    }
}
