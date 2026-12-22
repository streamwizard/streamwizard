package com.streamwizard.irl.stream

import android.content.Context
import android.util.Log
import com.streamwizard.irl.net.FrameTimingTrace
import java.io.BufferedOutputStream
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Debug switch "Write the app log of the next stream to a file (debug)" (SWIRL-200): while it is
 * on, every stream started from then on also writes the app process's own log lines (what
 * `adb logcat --pid=<app pid>` shows) to `files/frame-traces/applog-<yyyyMMdd-HHmmss>.txt`
 * (app-private, next to the frame traces; local time only in the name), because logcat's ring
 * buffer wraps during a field test. Every line is redacted first ([AppLogFormat.redact]); the
 * file stops at [AppLogFormat.CAP_BYTES] with a final "log cap reached" line. Off by default and
 * not saved: a new process starts with it off. Debug builds only. Pull the files with
 * `adb exec-out run-as com.streamwizard.irl cat files/frame-traces/<applog-….txt> > <file>`.
 */
object AppLog {
    private const val TAG = "SwirlAppLog"

    @Volatile
    var enabled: Boolean = false
        private set

    /** The directory while it is on (for a screen opened again), else null. */
    val currentDir: String? get() = if (enabled) dirPath else null

    @Volatile
    private var dirPath: String? = null

    fun dir(context: Context): File = FrameTimingTrace.dir(context)

    /** Turns it on or off for the streams started from now on; returns the directory when on. */
    fun set(context: Context, on: Boolean): String? {
        dirPath = dir(context).absolutePath
        enabled = on
        Log.i(TAG, if (on) "app log file on for the next stream" else "app log file off")
        return currentDir
    }
}

/**
 * One stream's app log file (SWIRL-200). [start] and [stop] return at once; the work runs on two
 * threads of its own ("swirl-applog-read" reads, "swirl-applog-write" redacts and writes; see
 * [AppLogCopier]), never on the main thread or a media thread, and logcat never waits for the
 * disk. The lines come from `logcat -v threadtime --pid=<own pid> -T <start>` as a child process
 * (an app may read its own process's logs without READ_LOGS); [START_LOOKBACK_MS] before
 * [start] so the lines of the Start press are in it too.
 *
 * Any failure (no directory, logcat does not start, a full or too slow disk, a failed write) ends
 * the file with a final line where it can and one log line here; the stream does not depend on
 * it. [stop] (stream over, the service leaving the foreground or destroyed) lets the last lines
 * through for [STOP_GRACE_MS], writes the final line, closes the file and ends logcat.
 *
 * [start] once, then [stop] once (from the same thread; the service's main thread).
 */
class AppLogRecorder(
    context: Context,
    /** The debug switch's `files/frame-traces`, or `files/diagnostics` for "Record diagnostics" (SWIRL-497). */
    private val dir: File = AppLog.dir(context),
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()
    private var stopped = false
    private var process: Process? = null
    private var copier: AppLogCopier? = null

    fun start() {
        val startMs = nowMs()
        Thread({ open(startMs) }, "swirl-applog-read").apply { isDaemon = true }.start()
    }

    fun stop() {
        synchronized(lock) {
            if (stopped) return
            stopped = true
        }
        Thread({
            try {
                Thread.sleep(STOP_GRACE_MS)
            } catch (_: InterruptedException) {
                // Finish now.
            }
            val c = synchronized(lock) { copier }
            if (c != null) c.finish() else endProcess()
        }, "swirl-applog-stop").apply { isDaemon = true }.start()
    }

    /** Reader thread: opens the file, starts logcat, then reads until the end. */
    private fun open(startMs: Long) {
        if (!dir.isDirectory && !dir.mkdirs()) {
            Log.w(TAG, "no app log file: cannot create ${dir.name}")
            return
        }
        val file = File(dir, AppLogFormat.fileName(startMs) { File(dir, it).exists() })
        val out = try {
            BufferedOutputStream(FileOutputStream(file), 64 * 1024)
        } catch (e: IOException) {
            Log.w(TAG, "no app log file: ${e.javaClass.simpleName}")
            return
        }
        val pid = android.os.Process.myPid()
        val proc = try {
            ProcessBuilder(
                "logcat", "-v", "threadtime", "--pid=$pid", "-T", AppLogFormat.logcatSince(startMs - START_LOOKBACK_MS),
            ).redirectErrorStream(true).start()
        } catch (e: IOException) {
            Log.w(TAG, "no app log file: logcat did not start (${e.javaClass.simpleName})")
            runCatching { out.write("# app log end: logcat did not start\n".toByteArray()) }
            runCatching { out.close() }
            return
        }
        val c = AppLogCopier(
            input = BufferedReader(InputStreamReader(proc.inputStream, Charsets.UTF_8), 16 * 1024),
            out = out,
            log = { Log.w(TAG, it) },
            onEnded = { endProcess() },
        )
        val stopNow = synchronized(lock) {
            process = proc
            copier = c
            stopped
        }
        try {
            val since = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date(startMs - START_LOOKBACK_MS))
            c.header("swirl app log (SWIRL-200), pid $pid, lines from $since local time, redacted, cap ${AppLogFormat.bytesText(AppLogFormat.CAP_BYTES)}")
        } catch (e: IOException) {
            Log.w(TAG, "no app log file: ${e.javaClass.simpleName}")
            runCatching { out.close() }
            endProcess()
            return
        }
        Log.i(TAG, "app log into ${dir.name}/${file.name}")
        if (stopNow) c.finish()
        Thread({ c.writeLoop() }, "swirl-applog-write").apply { isDaemon = true }.start()
        c.readLoop()
    }

    private fun endProcess() {
        val p = synchronized(lock) { process.also { process = null } } ?: return
        runCatching { p.destroy() }
    }

    private companion object {
        const val TAG = "SwirlAppLog"
        const val START_LOOKBACK_MS = 2_000L
        const val STOP_GRACE_MS = 500L
    }
}
