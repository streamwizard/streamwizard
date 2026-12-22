package com.streamwizard.irl.stream

import kotlin.math.abs

/**
 * The event log's bitrate lines (SWIRL-342): a variable link changes the target every few
 * seconds, and a line per change pushed everything else out of the 500-line log. Every change
 * goes to [trace] (the app log) instead. The event log gets the stream's first target, every drop
 * of [CUT] or more below the last logged value at once, and for a window of [WINDOW_MS] without
 * such a cut one line at its end: the value with its min and max since the last line, when it
 * moved by [STEP] or more (that range, or from the last logged value, so a slow drift still
 * shows). A window ends at the first snapshot after [WINDOW_MS]; the end of the stream writes
 * what is still open. A crash or kill loses the open window's summary (it is only in memory);
 * cuts are already written.
 */
internal class BitrateEventSummary(private val trace: (String) -> Unit) {
    /** The value of the newest event line; null: no line this stream yet. */
    private var logged: Int? = null
    private var loggedAtMs = 0L
    private var current = 0
    private var min = 0
    private var max = 0

    /** A change since the newest event line. */
    private var changed = false
    private var windowStartMs = 0L

    /** This window had a cut: no summary at its end. */
    private var lineInWindow = false

    /** One snapshot: [kbps] the sender's target (null: none yet), [live] the stream is live. */
    fun next(kbps: Int?, live: Boolean, nowMs: Long, out: MutableList<String>) {
        if (!live) {
            if (logged != null) summary(nowMs, out)
            logged = null
            current = 0
            changed = false
            return
        }
        if (kbps != null && kbps != current) change(kbps, nowMs, out)
        if (logged != null && nowMs - windowStartMs >= WINDOW_MS) {
            if (!lineInWindow) summary(nowMs, out)
            windowStartMs = nowMs
            lineInWindow = false
        }
    }

    private fun change(kbps: Int, nowMs: Long, out: MutableList<String>) {
        trace("bitrate: $kbps kbit/s")
        val falling = kbps < current
        current = kbps
        val ref = logged
        if (ref == null) {
            windowStartMs = nowMs
            lineInWindow = false
            logLine("bitrate: $kbps kbit/s", nowMs, out)
            return
        }
        min = minOf(min, kbps)
        max = maxOf(max, kbps)
        changed = true
        if (falling && kbps <= ref * (1 - CUT)) {
            logLine("bitrate cut: $ref -> $kbps kbit/s", nowMs, out)
            lineInWindow = true
        }
    }

    private fun summary(nowMs: Long, out: MutableList<String>) {
        val ref = logged ?: return
        if (!changed || (max - min < max * STEP && abs(current - ref) < ref * STEP)) return
        logLine("bitrate: $current kbit/s (min $min, max $max over ${(nowMs - loggedAtMs) / 1_000} s)", nowMs, out)
    }

    private fun logLine(line: String, nowMs: Long, out: MutableList<String>) {
        out += line
        logged = current
        loggedAtMs = nowMs
        min = current
        max = current
        changed = false
    }

    companion object {
        /** 60 s (the ticket's example was 30 s): a link that never settles writes about one summary a minute at most. */
        const val WINDOW_MS = 60_000L
        const val STEP = 0.10
        const val CUT = 0.20
    }
}
