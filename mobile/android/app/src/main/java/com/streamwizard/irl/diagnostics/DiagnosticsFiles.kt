package com.streamwizard.irl.diagnostics

import java.io.File

/**
 * What "Record diagnostics" (SWIRL-497) keeps in the app-private `files/diagnostics`: one app log
 * per stream (`applog-*.txt`, [com.streamwizard.irl.stream.AppLogRecorder]), crash traces
 * (`crash-*.txt`) and the serving cell ids ([CELL_IDS]). Plain [File]s, so the JVM tests run it.
 */
object DiagnosticsFiles {
    const val DIR_NAME = "diagnostics"
    const val CELL_IDS = "cell-ids.txt"
    const val MAX_BYTES: Long = 100L * 1024 * 1024
    const val APP_LOG_PREFIX = "applog-"
    const val CRASH_PREFIX = "crash-"
    const val MAX_CRASHES = 20
    const val MAX_CELL_ID_LINES = 5000

    fun dir(filesDir: File): File = File(filesDir, DIR_NAME)

    /** App logs, newest first. */
    fun appLogs(dir: File): List<File> = list(dir, APP_LOG_PREFIX)

    /** Crash traces, newest first. */
    fun crashes(dir: File): List<File> = list(dir, CRASH_PREFIX)

    /**
     * Keeps the newest [MAX_CRASHES] crash traces and the last [MAX_CELL_ID_LINES] cell id lines, then
     * deletes the oldest app logs until the folder is at or below [maxBytes]. Off the main thread.
     */
    fun prune(dir: File, maxBytes: Long = MAX_BYTES) {
        crashes(dir).drop(MAX_CRASHES).forEach { it.delete() }
        trimCellIds(File(dir, CELL_IDS))
        var total = dir.listFiles()?.sumOf { it.length() } ?: return
        for (f in appLogs(dir).asReversed()) {
            if (total <= maxBytes) return
            val size = f.length()
            if (f.delete()) total -= size
        }
    }

    private fun trimCellIds(file: File) {
        if (!file.isFile) return
        runCatching {
            val lines = file.readLines()
            if (lines.size > MAX_CELL_ID_LINES) file.writeText(lines.takeLast(MAX_CELL_ID_LINES).joinToString("\n", postfix = "\n"))
        }
    }

    /** "Record diagnostics" turned off: the app logs, crash traces and cell ids go. Off the main thread. */
    fun deleteAll(dir: File) {
        dir.deleteRecursively()
    }

    private fun list(dir: File, prefix: String): List<File> =
        dir.listFiles { f -> f.isFile && f.name.startsWith(prefix) && f.name.endsWith(".txt") }.orEmpty()
            .sortedWith(compareByDescending<File> { it.lastModified() }.thenByDescending { it.name })
}
