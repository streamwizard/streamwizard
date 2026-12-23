package com.streamwizard.irl.media

import android.content.Context
import android.util.Log
import com.streamwizard.irl.media.recording.LocalRecorder
import com.streamwizard.irl.media.recording.Mp4Output
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import com.streamwizard.irl.stream.FieldTestFiles
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/**
 * The local recordings of a [CameraEncodePipeline]: the camera test's and the stream recording
 * (SWIRL-199). Every call comes under the pipeline's lock.
 */
internal class PipelineRecording(
    private val context: Context,
    private val fanOut: AvFanOut,
    private val encoderInfo: () -> CameraEncodePipeline.EncoderInfo?,
    private val audioActive: () -> Boolean,
    private val requestKeyframe: () -> Unit,
    private val setError: (String?) -> Unit,
) {
    @Volatile var recorder: LocalRecorder? = null
        private set

    /** Set while [recorder] is a stream recording (SWIRL-199); under the lock. */
    private var streamRecording: StreamRecordingRun? = null

    /** A stream recording between parts: the last video restart left no encoder to record. Under the lock. */
    private var waitingForVideo: StreamRecordingRun? = null
    private val recordingPolicy = StreamRecordingPolicy()

    /**
     * The stream recording's directory (part 1) and its part numbers (SWIRL-199, SWIRL-122): every
     * recorder of the stream takes its parts from [parts], so a recorder that cuts a part while a
     * video restart starts the next recorder never writes the same part.
     */
    data class StreamRecordingRun(
        val dir: File,
        val onEnded: (StreamRecordingPolicy.EndReason) -> Unit,
        val layout: StreamRecordingLayout,
        val parts: AtomicInteger = AtomicInteger(1),
    )

    /**
     * Before a video restart: the stream recording that goes on in its next part afterwards
     * ([continueStreamRecording]), or null. The restart stops the recording either way.
     */
    fun continuingStreamRecording(): StreamRecordingRun? {
        waitingForVideo?.let { return it }
        val streamRun = streamRecording
        val continues = streamRun != null && recordingPolicy.continuesAfterVideoRestart(recorder?.endReason)
        return streamRun.takeIf { continues }
    }

    /**
     * After a video restart: [streamRun] goes on in its next part on the new encoder. Without one
     * (the camera or encoder did not start) it waits for the next restart; a part that cannot be
     * created ends it.
     */
    fun continueStreamRecording(streamRun: StreamRecordingRun) {
        if (encoderInfo() == null) {
            waitingForVideo = streamRun
            return
        }
        val part = streamRun.parts.incrementAndGet()
        val rec = startRecorderLocked(streamRun.layout.partDir(streamRun.dir, part), streamRun.onEnded, streamRun.layout, part, streamRun.parts)
        if (rec != null) streamRecording = streamRun else streamRun.onEnded(StreamRecordingPolicy.EndReason.CANNOT_CREATE)
    }

    /**
     * Starts writing to a new folder under the app-private `files/recordings/` (camera test screen;
     * not external storage, which is readable over USB: SWIRL-511). Kept 7 days ([FieldTestFiles]).
     */
    fun startRecording(): File? {
        recorder?.let { return it.dir }
        val dir = File(File(context.filesDir, FieldTestFiles.CAMERA_TEST_DIR), SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date()))
        val rec = startRecorderLocked(dir) ?: return null
        // The recording starts at the next CONFIG + keyframe; ask for one now instead of waiting.
        requestKeyframe()
        return rec.dir
    }

    /** Under the lock: a [LocalRecorder] into [dir] on the fan-out, or null (no encoder, no dir). */
    private fun startRecorderLocked(
        dir: File,
        onEnded: (StreamRecordingPolicy.EndReason) -> Unit = {},
        layout: StreamRecordingLayout = StreamRecordingLayout.Debug,
        part: Int = 1,
        parts: AtomicInteger = AtomicInteger(part),
    ): LocalRecorder? {
        val info = encoderInfo() ?: return null
        // Audio that is still starting (encoder delay measurement) counts: its config follows.
        val withAudio = audioActive()
        val mp4 = layout as? StreamRecordingLayout.Mp4
        val rec = try {
            LocalRecorder(
                dir,
                VideoStreamInfo(info.settings.codec, info.settings.width, info.settings.height, info.settings.frameRate),
                withAudio,
                onEnded = onEnded,
                debugFiles = mp4 == null,
                mp4Out = { n -> mp4?.output(dir, n) ?: Mp4Output.file(File(dir, "video.mp4")) },
                firstPart = part,
                partUs = mp4?.partUs,
                nextPart = parts::incrementAndGet,
                onPartFailed = mp4?.onPartFailed ?: {},
            )
        } catch (e: IllegalStateException) {
            setError(e.message)
            return null
        }
        recorder = rec
        fanOut.add(rec)
        Log.i(TAG, "recording to ${dir.absolutePath} (${if (withAudio) "video + audio" else "video only"})")
        return rec
    }

    /** [CameraEncodePipeline.startStreamRecording] once the pipeline runs. */
    fun startStreamRecording(dir: File, onEnded: (StreamRecordingPolicy.EndReason) -> Unit, layout: StreamRecordingLayout): Boolean {
        if (recorder != null) return false
        val run = StreamRecordingRun(dir, onEnded, layout)
        startRecorderLocked(dir, onEnded, layout, 1, run.parts) ?: return false
        streamRecording = run
        return true
    }

    /**
     * Ends the stream recording into [dir] with [layout] (if it is the current one) without waiting
     * for the disk. The streamer's recordings share their folder: the layout's stem tells them apart.
     */
    fun stopStreamRecording(dir: File, layout: StreamRecordingLayout) {
        val run = streamRecording ?: waitingForVideo ?: return
        if (run.dir != dir || run.layout != layout) return
        stopRecording()
    }

    /**
     * Stops the current recording. A stream recording closes its files on its own thread and
     * logs its summary there (returns null); the camera test's waits (up to 5 s) for its summary.
     */
    fun stopRecording(): LocalRecorder.Summary? {
        waitingForVideo = null
        val rec = recorder ?: return null
        fanOut.remove(rec)
        recorder = null
        if (streamRecording != null) {
            streamRecording = null
            rec.stopAsync { Log.i(TAG, "stream recording stopped: $it") }
            return null
        }
        return rec.stop().also { Log.i(TAG, "recording stopped: $it") }
    }
}

private const val TAG = "SwirlPipeline"
