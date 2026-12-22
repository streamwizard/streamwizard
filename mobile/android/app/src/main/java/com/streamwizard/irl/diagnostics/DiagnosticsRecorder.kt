package com.streamwizard.irl.diagnostics

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.streamwizard.irl.net.AndroidCellSignalReader
import com.streamwizard.irl.net.CellSignalLog
import com.streamwizard.irl.net.CellSignalReader
import com.streamwizard.irl.stream.AppLogRecorder
import java.io.File
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * What "Record diagnostics" (SWIRL-497) does while it is on; with it off nothing here runs.
 * - Each stream (any build): an [AppLogRecorder] into `files/diagnostics`, which is pruned to
 *   [DiagnosticsFiles.MAX_BYTES] (oldest app log first) at the stream's start and end, off the main thread.
 * - Each stream: the cell signal every [CELL_POLL_MS]: level lines into the event log, serving cell
 *   ids into [DiagnosticsFiles.CELL_IDS] (location data: sent only with "Location" ticked).
 * - Always while on: the crash handler ([DiagnosticsCrashHandler]).
 * - [obs]: the Cloud OBS phone side as `obs: ...` event log lines.
 * [start] and [stop] come from the streaming service (main thread).
 */
class DiagnosticsRecorder(
    context: Context,
    private val settings: DiagnosticsSettings,
    private val eventLog: (String) -> Unit,
    private val scope: CoroutineScope,
    private val cells: CellSignalReader = AndroidCellSignalReader(context),
    /** File work and the cell poll; never the main thread. */
    private val background: CoroutineDispatcher = Dispatchers.IO,
) {
    private val appContext = context.applicationContext
    val dir: File = DiagnosticsFiles.dir(appContext.filesDir)

    // Main thread only.
    private var appLog: AppLogRecorder? = null
    private var cellJob: Job? = null
    private var deleteJob: Job? = null

    init {
        scope.launch {
            settings.record.collect { on -> if (on) DiagnosticsCrashHandler.install(dir) else DiagnosticsCrashHandler.uninstall() }
        }
    }

    /** A stream entered the foreground; idempotent. Off: nothing. */
    fun start() {
        if (!settings.record.value || appLog != null) return
        appLog = AppLogRecorder(appContext, dir).also { it.start() }
        val gate = CellSignalLog()
        cellJob = scope.launch(background) {
            // Before the first cell id line: the cell id file is trimmed here, nothing appends meanwhile.
            DiagnosticsFiles.prune(dir)
            while (isActive) {
                cells.read(withCellId = true)?.let { s ->
                    gate.signalLine(s, SystemClock.elapsedRealtime())?.let(eventLog)
                    gate.cellIdLine(s)?.let(::appendCellId)
                }
                delay(CELL_POLL_MS)
            }
        }
    }

    /** The stream left the foreground; idempotent. */
    fun stop() {
        val recorder = appLog ?: return
        recorder.stop()
        appLog = null
        val job = cellJob
        cellJob = null
        job?.cancel()
        // The 100 MiB cap again, now with this stream's app log; after the poll's last append.
        scope.launch(background) {
            job?.join()
            DiagnosticsFiles.prune(dir)
        }
    }

    /** Turned on: from the next stream. A delete from turning it off just before does not run any more. Main thread. */
    fun turnOn() {
        deleteJob?.cancel()
        deleteJob = null
        settings.setRecord(true)
    }

    /** Cloud OBS socket and scene lines (the socket's own log text); only while on. Any thread. */
    fun obs(text: String) {
        if (settings.record.value) eventLog("obs: ${text.removePrefix("obs ")}")
    }

    /** The user said yes to turning it off: stops recording and deletes what was kept. Main thread. */
    fun turnOff() {
        settings.setRecord(false)
        stop()
        deleteJob?.cancel()
        deleteJob = scope.launch(background) {
            // After the app log's last lines (its stop grace is 500 ms).
            delay(1_000)
            DiagnosticsFiles.deleteAll(dir)
        }
    }

    private fun appendCellId(line: String) {
        try {
            dir.mkdirs()
            val time = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
            File(dir, DiagnosticsFiles.CELL_IDS).appendText("$time $line\n")
        } catch (e: IOException) {
            Log.w(TAG, "cell id not saved (${e.javaClass.simpleName})")
        }
    }

    private companion object {
        const val TAG = "SwirlDiagnostics"
        const val CELL_POLL_MS = 15_000L
    }
}
