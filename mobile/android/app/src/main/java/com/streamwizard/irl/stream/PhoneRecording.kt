package com.streamwizard.irl.stream

import android.content.Context
import android.os.Build
import android.os.Environment
import android.util.Log
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import com.streamwizard.irl.settings.SharedPreferencesAudioBitrate
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.util.concurrent.Executors

/**
 * Debug switch "Record on the phone for the next stream (debug)" (SWIRL-199): while it is on,
 * every stream started from then on is also recorded on the phone ([PhoneStreamRecorder]), as
 * ground truth for field tests: `video.mp4` (video and audio), the raw `video.hevc`/`video.h264`
 * and `audio.aac`, and `frames.csv` with every frame's `capture_ts_us`, in the app-private
 * `files/stream-recordings/<yyyyMMdd-HHmmss>/` (never external storage; no session id, key or
 * address in names or files). Off by default and not saved: a new process starts with it off.
 * Debug builds only. [note] is the line the Stream test screen shows about it.
 */
object PhoneRecording {
    private const val TAG = "SwirlPhoneRecording"

    @Volatile
    var enabled: Boolean = false
        private set

    /** The recordings' directory while it is on (for a screen opened again), else null. */
    val currentDir: String? get() = if (enabled) dirPath else null

    @Volatile
    private var dirPath: String? = null

    private val _note = MutableStateFlow<String?>(null)

    /** The latest about the phone recording: where it records, why it does not, why it ended. */
    val note: StateFlow<String?> = _note.asStateFlow()

    private val _problem = MutableStateFlow<RecordingProblem?>(null)

    /** The latest stream's recording is missing or incomplete (live view, Settings > Video); null while all is well. */
    val problem: StateFlow<RecordingProblem?> = _problem.asStateFlow()

    fun dir(context: Context): File = File(context.filesDir, StreamRecordingPolicy.DIR_NAME)

    /** Turns it on or off for the streams started from now on; returns the directory when on. */
    fun set(context: Context, on: Boolean): String? {
        dirPath = dir(context).absolutePath
        enabled = on
        if (!on) _note.value = null
        Log.i(TAG, if (on) "phone recording on for the next stream" else "phone recording off")
        return currentDir
    }

    internal fun setNote(text: String?) {
        _note.value = text
    }

    internal fun setProblem(problem: RecordingProblem?) {
        _problem.value = problem
    }

    /** A lost part: said unless something bigger is (the whole recording stopped). */
    internal fun addPartProblem(problem: RecordingProblem) {
        _problem.compareAndSet(null, problem)
    }

    /**
     * `StreamWizard/` under the shared [type] folder (Movies, Pictures) for the streamer's
     * recordings and snapshots (SWIRL-122): Android 11+ lets an app create media files there
     * without a permission, and the gallery shows them. Older Android or a folder that cannot be
     * made: the app's own [type] folder (kept until uninstall, reachable over USB).
     */
    @Suppress("DEPRECATION") // getExternalStoragePublicDirectory: only its path is used.
    fun sharedDir(context: Context, type: String): File {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val shared = File(Environment.getExternalStoragePublicDirectory(type), StreamRecordingPolicy.USER_DIR_NAME)
            if (shared.isDirectory || shared.mkdirs()) return shared
        }
        return File(context.getExternalFilesDir(type) ?: File(context.filesDir, type), StreamRecordingPolicy.USER_DIR_NAME)
    }
}

/**
 * Starts and stops the phone recording of a stream through [startRecording] / [stopRecording]
 * (the stream pipeline's): the debug switch (SWIRL-199, [PhoneRecording], everything into
 * `files/stream-recordings/<time>/`) or the streamer's setting "Record on the phone" (SWIRL-122,
 * [userEnabled]: MP4 only, in 10-minute parts `StreamWizard-<time>-01.mp4`, … in Movies/StreamWizard:
 * pending MediaStore videos on Android 10+ ([store]), else the app's own Movies folder). The debug
 * switch wins when both are on.
 *
 * - [onPipelineStarted]: the stream controller calls it on its control thread when the stream
 *   goes live. It applies the free-space rule ([StreamRecordingPolicy.decideStart]: 10 minutes at
 *   the streamer's maximum video bitrate plus audio, every copy, plus a 1 GB reserve); not
 *   enough: no recording, one log line and the note. Else [startRecording].
 * - The recording runs on the pipeline's frames, so it goes on through connection drops and
 *   session switches. It stops with the stream ([stop], or the pipeline's stop), on power
 *   protection's heat or memory stop ([stop] from PowerGuard), or early on its own when the disk
 *   does not keep up or space runs low (the note says so; the stream goes on).
 * - [stop]: returns at once; the recording closes on this class's own thread, never the caller's.
 * - Created with the stream controller: removes the parts a killed app left unfinished, and
 *   publishes complete ones the gallery did not take before ([store]).
 *
 * What the streamer should know (not recording, stopped early, a part lost) is also
 * [PhoneRecording.problem], until the next stream starts. Every note also goes to [events] (the
 * event log, in "Share event log" and Send diagnostics).
 */
class PhoneStreamRecorder(
    context: Context,
    private val startRecording: (File, (StreamRecordingPolicy.EndReason) -> Unit, StreamRecordingLayout) -> Boolean,
    private val stopRecording: (File, StreamRecordingLayout) -> Unit,
    private val debugEnabled: () -> Boolean = { BuildConfig.DEBUG && PhoneRecording.enabled },
    private val userEnabled: () -> Boolean = { false },
    private val events: (String) -> Unit = {},
    private val store: RecordingStore? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) RecordingStore(context) else null,
    /** Free bytes for the app on a file system (tests). */
    private val freeBytes: (File) -> Long = File::getUsableSpace,
) {
    private val appContext = context.applicationContext
    private val stopper = Executors.newSingleThreadExecutor { Thread(it, "swirl-phone-rec").apply { isDaemon = true } }
    private val debugPolicy = StreamRecordingPolicy()
    private val mp4Policy = StreamRecordingPolicy(copies = 1)

    /** The recording [onPipelineStarted] started last. */
    @Volatile
    private var current: Pair<File, StreamRecordingLayout>? = null

    init {
        store?.let { s ->
            // Only parts from before this process: a recording started meanwhile is pending too.
            val beforeSec = System.currentTimeMillis() / 1_000
            stopper.execute {
                val settled = runCatching { s.settleUnfinished(beforeSec) }.getOrNull() ?: return@execute
                if (settled.deleted > 0) note("Removed ${settled.deleted} unfinished recording part(s) a closed app left in Movies/StreamWizard")
                if (settled.published > 0) note("Saved ${settled.published} complete recording part(s) of an earlier stream in Movies/StreamWizard")
            }
        }
    }

    /** Control thread, when the stream goes live; [maxVideoBps] is the stream's highest video bitrate. */
    fun onPipelineStarted(maxVideoBps: Int) {
        PhoneRecording.setProblem(null)
        val debug = debugEnabled()
        if (!debug && !userEnabled()) return
        // With the store the parts go to MediaStore; the app's own Movies folder is on the same
        // volume, so its free space is theirs.
        val root = when {
            debug -> PhoneRecording.dir(appContext)
            store != null -> appContext.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: appContext.filesDir
            else -> PhoneRecording.sharedDir(appContext, Environment.DIRECTORY_MOVIES)
        }
        if (!root.isDirectory && !root.mkdirs()) {
            note("Not recording on the phone: cannot create ${root.name}", RECORDING_NO_FOLDER)
            return
        }
        val policy = if (debug) debugPolicy else mp4Policy
        // usableSpace on purpose: conservative (clearable cache does not count), and the recorder
        // checks the same number while it records.
        val free = runCatching { freeBytes(root) }.getOrDefault(0L)
        when (val decision = policy.decideStart(true, free, maxVideoBps, SharedPreferencesAudioBitrate(appContext).loadKbps() * 1_000)) {
            StreamRecordingPolicy.StartDecision.Off -> Unit
            is StreamRecordingPolicy.StartDecision.NotEnoughSpace -> note(decision.note, recordingNoSpace(decision))
            is StreamRecordingPolicy.StartDecision.Record -> {
                val now = System.currentTimeMillis()
                val (dir, layout) = if (debug) {
                    File(root, StreamRecordingPolicy.dirName(now) { File(root, it).exists() }) to StreamRecordingLayout.Debug
                } else {
                    // MediaStore renames a taken name itself.
                    val stamp = StreamRecordingPolicy.dirName(now) { store == null && File(root, StreamRecordingPolicy.mp4PartName("$USER_PREFIX$it", 1)).exists() }
                    root to StreamRecordingLayout.Mp4("$USER_PREFIX$stamp", store = store?.let { it::output }, onPartFailed = ::partFailed)
                }
                if (startRecording(dir, { reason -> note(policy.endedNote(reason), recordingEnded(reason)) }, layout)) {
                    current = dir to layout
                    val where = when {
                        layout !is StreamRecordingLayout.Mp4 -> "${StreamRecordingPolicy.DIR_NAME}/${dir.name}"
                        // store is only set on Q+; the SDK check is for lint (NewApi).
                        store != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> "${RecordingStore.RELATIVE_PATH}${layout.stem}-*.mp4"
                        else -> "${root.name}/${layout.stem}-*.mp4"
                    }
                    PhoneRecording.setNote("Recording on the phone: $where")
                    events("phone recording: $where")
                    Log.i(TAG, "phone recording into $where (${StreamRecordingPolicy.formatBytes(decision.freeBytes)} free)")
                } else {
                    note("Not recording on the phone: no video encoder running", RECORDING_NO_CAMERA)
                }
            }
        }
    }

    /** Stops the recording this started, if it still runs (then true); returns at once. */
    fun stop(): Boolean {
        val (dir, layout) = current ?: return false
        current = null
        stopper.execute { stopRecording(dir, layout) }
        return true
    }

    private fun partFailed(name: String) {
        note("Phone recording: $name could not be saved")
        PhoneRecording.addPartProblem(recordingPartFailed(name))
    }

    private fun note(text: String, problem: RecordingProblem? = null) {
        Log.w(TAG, text)
        PhoneRecording.setNote(text)
        problem?.let(PhoneRecording::setProblem)
        events(text)
    }

    private companion object {
        const val TAG = "SwirlPhoneRecording"
        const val USER_PREFIX = "StreamWizard-"
    }
}

