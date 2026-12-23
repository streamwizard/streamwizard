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

/**
 * Records the encoded streams into [dir]:
 *
 * - `video.hevc` / `video.h264`: the raw Annex B video exactly as the protocol sends it
 *   (CONFIG frame bytes before every keyframe);
 * - `audio.aac` (when [withAudio]): the AAC access units with an ADTS header each, for
 *   standalone checks (`ffprobe audio.aac`); the protocol sends them raw;
 * - `video.mp4`: video and audio through MediaMuxer, for playback and the A/V sync analysis;
 * - `frames.csv`: `index,type,capture_ts_us,size_bytes` per frame, audio included (types `key`,
 *   `delta`, `config`, `audio`, `audio_config`), in arrival order.
 *
 * Starts at the first video CONFIG frame ([RecordingGate]); audio from before it is dropped.
 * Without [withAudio] (no microphone permission or microphone failed) it records video only.
 *
 * The streamer's recording (SWIRL-122) writes the MP4 only (no [debugFiles]) to [mp4Out] of part
 * [firstPart], and with [partUs] starts the next part ([nextPart]) at the first keyframe after
 * that long ([Mp4Parts]), until it is stopped: an MP4 is only playable once closed, so a killed
 * app loses one part at most.
 *
 * Never holds back the encoders (SWIRL-199): [onFrame] runs on the encoder threads (under the
 * fan-out's lock) and only queues; files are written on the recorder's own thread. The queue is
 * bounded ([StreamRecordingPolicy.admit]). A frame that does not fit, a failed write, files that
 * cannot be created, or free space under the reserve ([StreamRecordingPolicy.spaceTooLow], looked
 * at about every [StreamRecordingPolicy.spaceCheckEveryBytes] of frames) end the recording at once
 * with one log line: the files are closed with what they have, later frames are dropped, and
 * [onEnded] is called once (on the thread that noticed; it must not block). The stream and the
 * other sinks never notice.
 */
class LocalRecorder(
    val dir: File,
    private val info: VideoStreamInfo,
    private val withAudio: Boolean,
    private val policy: StreamRecordingPolicy = StreamRecordingPolicy(),
    /** Free bytes for the app on [dir]'s file system; called on the recorder thread. */
    private val freeBytes: (File) -> Long = File::getUsableSpace,
    private val onEnded: (StreamRecordingPolicy.EndReason) -> Unit = {},
    /** The raw video and audio files and `frames.csv` next to the MP4 (debug). */
    private val debugFiles: Boolean = true,
    /** Where the MP4 of part n goes. */
    private val mp4Out: (Int) -> Mp4Output = { Mp4Output.file(File(dir, "video.mp4")) },
    private val firstPart: Int = 1,
    /** Next MP4 part after this long (at a keyframe); null: one MP4. */
    partUs: Long? = null,
    /** The number of the next part; shared by the recorders of one stream, so no two write the same part. */
    private val nextPart: () -> Int = AtomicInteger(firstPart)::incrementAndGet,
    /** An MP4 part (by name) that could not be finalized or saved; called on the recorder thread. */
    private val onPartFailed: (String) -> Unit = {},
) : EncodedFrameSink {

    data class Summary(
        val dir: File,
        val videoFrames: Long,
        val configFrames: Long,
        val audioFrames: Long,
        val bytes: Long,
        /** First recorded audio frame minus the recording start (first video frame), µs. */
        val avStartOffsetUs: Long?,
        val mp4HasAudio: Boolean,
        val error: String?,
        /** Why it ended before it was stopped (SWIRL-199); null when it ran until stopped. */
        val endedEarly: StreamRecordingPolicy.EndReason? = null,
    )

    private val io = Executors.newSingleThreadExecutor { Thread(it, "swirl-recorder") }
    private val gate = RecordingGate()
    private val videoFrames = AtomicLong()
    private val configFrames = AtomicLong()
    private val audioFrames = AtomicLong()
    private val bytes = AtomicLong()

    /** Queued and not yet written: what [StreamRecordingPolicy.admit] bounds. */
    private val pendingBytes = AtomicLong()
    private val pendingFrames = AtomicInteger()

    @Volatile
    var error: String? = null
        private set

    /** Set once when the recording ended before it was stopped; later frames are dropped. */
    @Volatile
    var endReason: StreamRecordingPolicy.EndReason? = null
        private set

    /** First recorded audio frame minus the recording start, µs; null until both are known. */
    @Volatile
    var avStartOffsetUs: Long? = null
        private set

    /** No more frames are taken (ended or stopped). Written under `this`. */
    @Volatile
    private var closed = false

    /** [stop] or [stopAsync] ran. Under `this`. */
    private var stopped = false

    @Volatile
    private var mp4HasAudio = false

    // Recorder thread only.
    private var raw: FileChannel? = null
    private var aac: AdtsWriter? = null
    private var csv: BufferedWriter? = null
    private lateinit var mp4: Mp4Writer
    private val parts = partUs?.let(::Mp4Parts)
    private var index = 0L
    private var filesClosed = false
    private var bytesSinceSpaceCheck = 0L

    val framesWritten get() = videoFrames.get()
    val audioFramesWritten get() = audioFrames.get()

    init {
        check(dir.isDirectory || dir.mkdirs()) { "Cannot create $dir" }
        io.execute {
            try {
                if (debugFiles) {
                    raw = FileOutputStream(File(dir, "video.${info.codec.fileExtension}")).channel
                    if (withAudio) aac = AdtsWriter(File(dir, "audio.aac"))
                    csv = File(dir, "frames.csv").bufferedWriter().apply { write("index,type,capture_ts_us,size_bytes\n") }
                }
                mp4 = Mp4Writer(mp4Out(firstPart), info, expectAudio = withAudio)
            } catch (e: IOException) {
                end(StreamRecordingPolicy.EndReason.CANNOT_CREATE, "${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }

    @Synchronized
    override fun onFrame(frame: EncodedFrame) {
        if (closed) return
        val frames = gate.accept(frame)
        if (frames.isEmpty()) return
        val size = frames.sumOf { it.size.toLong() }
        val queuedFrames = pendingFrames.get()
        val queuedBytes = pendingBytes.get()
        if (!policy.admit(queuedBytes, queuedFrames, size.toInt())) {
            end(StreamRecordingPolicy.EndReason.QUEUE_FULL, "$queuedFrames frames, $queuedBytes B queued")
            return
        }
        pendingBytes.addAndGet(size)
        pendingFrames.addAndGet(frames.size)
        val start = gate.startTsUs
        try {
            io.execute {
                try {
                    frames.forEach { write(it, start) }
                } finally {
                    pendingBytes.addAndGet(-size)
                    pendingFrames.addAndGet(-frames.size)
                }
            }
        } catch (e: RejectedExecutionException) {
            // A frame raced with stop(); the recording is already closed.
        }
    }

    private fun write(frame: EncodedFrame, startTsUs: Long?) {
        if (endReason != null || filesClosed) return
        try {
            when (frame.type) {
                FrameType.KEY, FrameType.DELTA, FrameType.CONFIG -> raw?.let { ch ->
                    val data = frame.data()
                    while (data.hasRemaining()) ch.write(data)
                }
                FrameType.AUDIO_CONFIG, FrameType.AUDIO -> aac?.write(frame)
            }
            csv?.write("${index++},${frame.type.name.lowercase()},${frame.captureTsUs},${frame.size}\n")
            // Once stopped, the queued tail stays in this part: after a video restart the next
            // recorder already writes the next one.
            if (!closed) {
                parts?.cut(frame)?.let { opening ->
                    closeMp4()
                    mp4 = Mp4Writer(mp4Out(nextPart()), info, expectAudio = withAudio)
                    Log.i(TAG, "next part: ${mp4.name}")
                    opening.forEach(mp4::write)
                }
            }
            mp4.write(frame)
            bytes.addAndGet(frame.size.toLong())
            when (frame.type) {
                FrameType.CONFIG -> configFrames.incrementAndGet()
                FrameType.KEY, FrameType.DELTA -> videoFrames.incrementAndGet()
                FrameType.AUDIO -> {
                    if (audioFrames.incrementAndGet() == 1L && startTsUs != null) {
                        avStartOffsetUs = frame.captureTsUs - startTsUs
                        Log.i(TAG, "first audio frame ${avStartOffsetUs} us after the first video frame")
                    }
                }
                FrameType.AUDIO_CONFIG -> Unit
            }
        } catch (e: Exception) {
            end(StreamRecordingPolicy.EndReason.WRITE_FAILED, "${e.javaClass.simpleName}: ${e.message}")
            return
        }
        bytesSinceSpaceCheck += frame.size
        if (policy.spaceCheckDue(bytesSinceSpaceCheck)) {
            bytesSinceSpaceCheck = 0
            val free = runCatching { freeBytes(dir) }.getOrDefault(Long.MAX_VALUE)
            if (policy.spaceTooLow(free)) end(StreamRecordingPolicy.EndReason.LOW_SPACE, "${free / 1_000_000} MB free")
        }
    }

    /**
     * Ends the recording before it is stopped: no more frames; the files are closed on the
     * recorder thread with what they have. Never blocks (called on the encoder threads and the
     * recorder thread). Does nothing once ended or stopped.
     */
    private fun end(reason: StreamRecordingPolicy.EndReason, detail: String) {
        synchronized(this) {
            if (closed) return
            closed = true
        }
        endReason = reason
        if (error == null) error = "Recording ended: ${reason.text}"
        Log.w(TAG, "recording ended early: ${reason.text} ($detail); the stream goes on")
        try {
            io.execute(::closeFiles)
        } catch (e: RejectedExecutionException) {
            // stop() is closing them.
        }
        runCatching { onEnded(reason) }
    }

    /** Recorder thread; the first call closes, later ones do nothing. */
    private fun closeFiles() {
        if (filesClosed) return
        filesClosed = true
        raw?.let { runCatching { it.force(false); it.close() } }
        aac?.let { runCatching { it.close() } }
        csv?.let { runCatching { it.close() } }
        if (::mp4.isInitialized) closeMp4()
    }

    /** Recorder thread: finalizes the current MP4 part. */
    private fun closeMp4() {
        mp4HasAudio = mp4.hasAudio
        val failed = try {
            mp4.close()
        } catch (e: RuntimeException) {
            "${mp4.name} could not be finalized (${e.javaClass.simpleName})"
        }
        if (failed == null) return
        if (error == null) error = failed
        if (mp4.opened) runCatching { onPartFailed(mp4.name) }
    }

    private fun summary() = Summary(
        dir, videoFrames.get(), configFrames.get(), audioFrames.get(), bytes.get(), avStartOffsetUs, mp4HasAudio, error, endReason,
    )

    /** Takes no more frames; false when it was stopped before. */
    private fun markStopped(): Boolean = synchronized(this) {
        closed = true
        if (stopped) return false
        stopped = true
        true
    }

    /** Flushes and closes every file. Blocks until done (up to 5 s). */
    fun stop(): Summary {
        if (markStopped()) {
            io.execute(::closeFiles)
            io.shutdown()
            if (!io.awaitTermination(5, TimeUnit.SECONDS)) Log.w(TAG, "recorder did not finish in time")
        }
        return summary()
    }

    /**
     * [stop] without waiting (SWIRL-199: a stream's stop and its video restarts never wait for
     * the disk): the files are closed on the recorder thread after the queued frames, then
     * [onDone] runs there with the summary. Returns at once.
     */
    fun stopAsync(onDone: (Summary) -> Unit = {}) {
        if (!markStopped()) return
        io.execute {
            closeFiles()
            runCatching { onDone(summary()) }
        }
        io.shutdown()
    }

    private companion object {
        const val TAG = "SwirlRecorder"
    }
}
