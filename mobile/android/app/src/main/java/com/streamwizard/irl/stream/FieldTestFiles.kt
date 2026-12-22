package com.streamwizard.irl.stream

import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import com.streamwizard.irl.net.FrameTimingTrace
import java.io.File

/**
 * Retention of the debug field-test files (SWIRL-511): at app start every
 * entry in the app-private folders below whose newest file is older than [MAX_AGE_MS] is deleted.
 * - `files/frame-traces`: frame timing traces, the location log (full-precision coordinates)
 *   and the debug app log.
 * - `files/stream-recordings`: the debug phone recordings (SWIRL-199).
 * - `files/recordings`: the Camera test recordings.
 * The streamer's own recordings in Movies/StreamWizard (SWIRL-122) are never touched, and neither
 * is `files/diagnostics` (size-capped by [com.streamwizard.irl.diagnostics.DiagnosticsFiles]).
 * Plain [File]s, so the JVM tests run it.
 */
object FieldTestFiles {
    const val CAMERA_TEST_DIR = "recordings"
    const val MAX_AGE_MS: Long = 7L * 24 * 60 * 60 * 1000
    private val DIR_NAMES = listOf(FrameTimingTrace.DIR_NAME, StreamRecordingPolicy.DIR_NAME, CAMERA_TEST_DIR)

    /** Deletes the entries older than [maxAgeMs]; returns how many. Off the main thread. */
    fun deleteOld(filesDir: File, nowMs: Long, maxAgeMs: Long = MAX_AGE_MS): Int {
        val cutoff = nowMs - maxAgeMs
        var n = 0
        for (name in DIR_NAMES) {
            File(filesDir, name).listFiles()?.forEach { entry ->
                // A folder (one recording) counts by its newest file, so a long run is kept whole.
                val newest = entry.walk().filter { it.isFile }.maxOfOrNull { it.lastModified() } ?: entry.lastModified()
                if (newest < cutoff && entry.deleteRecursively()) n++
            }
        }
        return n
    }
}
