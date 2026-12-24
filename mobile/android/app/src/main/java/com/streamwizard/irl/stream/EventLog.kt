package com.streamwizard.irl.stream

import java.io.File
import java.io.IOException
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The in-app event log (SWIRL-126): the last [EventLogFormat.MAX_LINES] lines
 * `HH:mm:ss.SSS <text>`, each redacted before it is kept. Saved to [file] (app-private) so it
 * survives a restart: each line is appended, and past 2x the max the file is trimmed back to the
 * max (SWIRL-497). All file work runs on [io], never on the caller's thread.
 */
class EventLog(
    private val file: File,
    private val io: Executor = Executors.newSingleThreadExecutor { r -> Thread(r, "swirl-event-log").apply { isDaemon = true } },
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()
    private val _lines = MutableStateFlow<List<String>>(emptyList())
    val lines: StateFlow<List<String>> = _lines.asStateFlow()

    private val _lastStreamCutOff = MutableStateFlow(false)

    /**
     * The app went away while the last stream was live and nobody was told yet (SW-876), from the
     * saved lines once they are loaded. Until [dismissCutOff] or the next stream.
     */
    val lastStreamCutOff: StateFlow<Boolean> = _lastStreamCutOff.asStateFlow()
    private var cutOffLogged = false

    /** Lines in [file] (they can be up to 2x [EventLogFormat.MAX_LINES]); [io] thread only. */
    private var fileLines = 0

    init {
        io.execute {
            val old = try {
                if (file.exists()) file.readLines() else emptyList()
            } catch (e: IOException) {
                emptyList()
            }
            fileLines = old.size
            // Lines added before the load finished stay after the saved ones; their appends are queued after this.
            synchronized(lock) {
                _lastStreamCutOff.value = EventLogFormat.endsLive(old) && !EventLogFormat.endsLive(_lines.value)
                _lines.value = (old + _lines.value).takeLast(EventLogFormat.MAX_LINES)
            }
            trimIfLong()
        }
    }

    /** Any thread. */
    fun add(text: String) {
        val line = EventLogFormat.line(clock(), text)
        // Queued inside the lock: the file gets the lines in the order memory has them.
        synchronized(lock) {
            _lines.value = (_lines.value + line).takeLast(EventLogFormat.MAX_LINES)
            io.execute { append(line) }
            if (EventLogFormat.endsLive(listOf(line))) _lastStreamCutOff.value = false
        }
    }

    /** The streamer sees that the last stream was cut off: the next start does not say it again. Any thread, repeatable. */
    fun cutOffShown() = synchronized(lock) {
        if (_lastStreamCutOff.value && !cutOffLogged) add(EventLogFormat.CUT_OFF)
        cutOffLogged = true
    }

    fun dismissCutOff() {
        _lastStreamCutOff.value = false
    }

    /** Appends one line (SWIRL-497: 5000 lines are too many to rewrite per event). */
    private fun append(line: String) {
        try {
            file.appendText(line + "\n")
            fileLines++
        } catch (e: IOException) {
            // Best effort: the log in memory still works.
        }
        trimIfLong()
    }

    /**
     * Past 2x the max, rewrites the file with its own last [EventLogFormat.MAX_LINES] lines (not
     * memory: queued appends would double). The line that says the stream is live stays, as the first.
     */
    private fun trimIfLong() {
        if (fileLines <= 2 * EventLogFormat.MAX_LINES) return
        try {
            val all = file.readLines()
            val last = all.takeLast(EventLogFormat.MAX_LINES)
            val live = EventLogFormat.lastStreamLine(all).takeIf { EventLogFormat.lastStreamLine(last) == null }
            val keep = if (live == null) last else listOf(live) + last.drop(1)
            file.writeText(keep.joinToString("\n", postfix = "\n"))
            fileLines = keep.size
        } catch (e: IOException) {
            // Best effort: tried again at the next line.
        }
    }

    companion object {
        const val FILE_NAME = "event-log.txt"
    }
}
