package com.streamwizard.irl.diagnostics

import com.streamwizard.irl.stream.AppLogFormat
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Crash traces for "Record diagnostics" (SWIRL-497): an uncaught exception writes its redacted
 * stack trace to `files/diagnostics/crash-<yyyyMMdd-HHmmss>.txt`, then hands on to [previous]
 * (Sentry's handler, then Android's), so the app still crashes and reports as before. Installed
 * only while the setting is on ([install], [uninstall]).
 */
class DiagnosticsCrashHandler(
    private val dir: File,
    val previous: Thread.UncaughtExceptionHandler?,
    private val nowMs: () -> Long = System::currentTimeMillis,
) : Thread.UncaughtExceptionHandler {
    /** False after [uninstall] when another handler was put above this one: it only hands on then. */
    @Volatile
    var active = true

    override fun uncaughtException(t: Thread, e: Throwable) {
        if (active) runCatching { write(t.name, e) }
        previous?.uncaughtException(t, e)
    }

    /** Writes the file; returns it. */
    fun write(threadName: String, e: Throwable): File {
        dir.mkdirs()
        val now = nowMs()
        val file = File(dir, fileName(now) { File(dir, it).exists() })
        file.writeText(text(threadName, e, now))
        return file
    }

    companion object {
        /** `crash-<yyyyMMdd-HHmmss>.txt` in local time; `-2`, `-3`, ... when [exists] says it is taken. */
        fun fileName(epochMs: Long, zone: TimeZone = TimeZone.getDefault(), exists: (String) -> Boolean = { false }): String {
            val base = DiagnosticsFiles.CRASH_PREFIX + SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply { timeZone = zone }.format(Date(epochMs))
            if (!exists("$base.txt")) return "$base.txt"
            var n = 2
            while (exists("$base-$n.txt")) n++
            return "$base-$n.txt"
        }

        /** A header and the stack trace, every line redacted. */
        fun text(threadName: String, e: Throwable, epochMs: Long): String = buildString {
            val time = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS Z", Locale.US).format(Date(epochMs))
            append("# crash at $time on thread ").append(AppLogFormat.redact(threadName)).append('\n')
            for (line in e.stackTraceToString().lineSequence()) if (line.isNotEmpty()) append(AppLogFormat.redact(line)).append('\n')
        }

        /** The one this process installed; stays set while another handler sits above it. */
        private var installed: DiagnosticsCrashHandler? = null

        /** Puts a handler writing into [dir] in front of the current default one; idempotent. */
        @Synchronized
        fun install(dir: File) {
            installed?.let {
                it.active = true
                return
            }
            installed = DiagnosticsCrashHandler(dir, Thread.getDefaultUncaughtExceptionHandler()).also(Thread::setDefaultUncaughtExceptionHandler)
        }

        /** Takes it out again; with another handler above it, it stays in the chain and only hands on. */
        @Synchronized
        fun uninstall() {
            val h = installed ?: return
            h.active = false
            if (Thread.getDefaultUncaughtExceptionHandler() === h) {
                Thread.setDefaultUncaughtExceptionHandler(h.previous)
                installed = null
            }
        }
    }
}
