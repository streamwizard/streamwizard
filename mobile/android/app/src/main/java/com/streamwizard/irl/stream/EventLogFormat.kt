package com.streamwizard.irl.stream

import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.ui.screens.label
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** The pure parts of the in-app event log (SWIRL-126): line format and the diagnostics text. */
object EventLogFormat {
    /** About 4 h live with heat and cell lines (SWIRL-497). */
    const val MAX_LINES = 5000

    private const val STREAM = "stream: "

    /** The line of a stream that goes to [phase]. */
    fun phaseLine(phase: StreamPhase): String = STREAM + phase.name.lowercase()

    /** The line once the streamer was told that the last stream was cut off. */
    const val CUT_OFF = STREAM + "cut off, the app had stopped"

    /** The last of [lines] that says what the stream does. */
    fun lastStreamLine(lines: List<String>): String? = lines.lastOrNull { it.startsWith(STREAM, startIndex = TEXT_AT) }

    /** After [lines] a stream was live: a stop, also one that did not finish, has a line of its own. */
    fun endsLive(lines: List<String>): Boolean = lastStreamLine(lines)?.substring(TEXT_AT) == phaseLine(StreamPhase.STREAMING)

    /** `HH:mm:ss.SSS <text>` in local time; [text] redacted ([AppLogFormat.redact]), one line. */
    fun line(epochMs: Long, text: String, zone: TimeZone = TimeZone.getDefault()): String {
        val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US).apply { timeZone = zone }.format(Date(epochMs))
        return "$time ${AppLogFormat.redact(text.replace('\n', ' '))}"
    }

    /**
     * Epoch ms of the first and last of [lines] (`HH:mm:ss.SSS ...`, local time): the last line is the
     * latest moment at or before [nowMs] with its time of day; the first is counted back from it by
     * the gaps between lines, a step back in the clock being a midnight. Null when none parse.
     */
    fun timeRange(lines: List<String>, nowMs: Long, zone: TimeZone = TimeZone.getDefault()): Pair<Long, Long>? {
        val times = lines.mapNotNull(::timeOfDayMs)
        if (times.isEmpty()) return null
        val nowTod = Math.floorMod(nowMs + zone.getOffset(nowMs), DAY_MS)
        val last = nowMs - Math.floorMod(nowTod - times.last(), DAY_MS)
        var back = 0L
        for (i in times.lastIndex downTo 1) back += Math.floorMod(times[i] - times[i - 1], DAY_MS)
        return (last - back) to last
    }

    private const val DAY_MS = 86_400_000L

    /** Where the text of a [line] starts. */
    private const val TEXT_AT = 13

    private fun timeOfDayMs(line: String): Long? {
        if (line.length < 12 || line[2] != ':' || line[5] != ':' || line[8] != '.') return null
        val h = line.substring(0, 2).toIntOrNull() ?: return null
        val m = line.substring(3, 5).toIntOrNull() ?: return null
        val s = line.substring(6, 8).toIntOrNull() ?: return null
        val ms = line.substring(9, 12).toIntOrNull() ?: return null
        return ((h * 60L + m) * 60 + s) * 1000 + ms
    }

    /** The shared diagnostics file: [info] lines, then the event log; every line redacted again. */
    fun diagnosticsText(info: List<String>, lines: List<String>): String = buildString {
        append("# StreamWizard Live diagnostics\n")
        for (l in info) append(AppLogFormat.redact(l)).append('\n')
        append("\n# Event log (${lines.size} lines)\n")
        for (l in lines) append(AppLogFormat.redact(l)).append('\n')
    }
}

/**
 * Turns consecutive [StreamState] snapshots into event lines (SWIRL-126): a line only when a value
 * changes, never per stats tick. The bitrate target is summarised ([BitrateEventSummary],
 * SWIRL-342): every change goes to [trace] (the app log), the event log gets cuts and one line per
 * window. [monotonicMs]: a monotonic clock in ms (`SystemClock.elapsedRealtime`), so a wall-clock change cannot stretch or shrink a window.
 */
class StreamEventDiff(private val monotonicMs: () -> Long, trace: (String) -> Unit = {}) {
    private var prev: StreamState? = null
    private val bitrate = BitrateEventSummary(trace)

    fun next(s: StreamState): List<String> {
        // The first snapshot is the starting point (saved settings), not an event.
        val p = prev ?: run { prev = s; return emptyList() }
        prev = s
        val out = mutableListOf<String>()
        if (s.phase != p.phase) out += EventLogFormat.phaseLine(s.phase)
        if (s.message != p.message && s.message != null) out += "message: ${s.message}"
        val up = s.uplink
        if (up?.state != p.uplink?.state && up != null && up.state != UplinkState.IDLE) {
            out += "sender: ${up.state.label()}" + (up.failReason?.let { " (${it.label})" } ?: "")
        }
        if (up?.error != p.uplink?.error && up?.error != null) out += "sender error: ${up.error}"
        if (s.recovery != p.recovery) out += "recovery: ${s.recovery.label ?: "done"}"
        if (s.sessionSwitches > p.sessionSwitches) out += "switched to a new session (${s.sessionSwitches} this stream)"
        if (s.sessionRequestsFailed > p.sessionRequestsFailed) out += "new session request failed: ${s.recoveryMessage ?: "?"}"
        if (s.sessionRenewals > p.sessionRenewals) out += "session renewed"
        if (s.sessionRenewFailures > p.sessionRenewFailures) out += "session renewal failed: ${s.renewalMessage ?: "?"}"
        val video = videoProblemLabel(s.media.video)
        if (video != videoProblemLabel(p.media.video)) out += "video: ${video ?: "ok"}"
        val audio = audioProblemLabel(s.media.audio)
        if (audio != audioProblemLabel(p.media.audio)) out += "audio: ${audio ?: "ok"}"
        if (s.micMuted != p.micMuted) out += if (s.micMuted) "mic muted" else "mic unmuted"
        if (s.maxBitrateKbps != p.maxBitrateKbps) out += "max bitrate: ${s.maxBitrateKbps} kbit/s"
        linkEvents(p, s, out)
        bitrate.next(up?.bitrateTargetKbps, s.isLive, monotonicMs(), out)
        return out
    }

    private fun linkEvents(p: StreamState, s: StreamState, out: MutableList<String>) {
        val before = p.links.associateBy { it.linkId }
        val now = s.links.associateBy { it.linkId }
        for (l in s.links) {
            val name = "${l.kind.label}#${l.linkId}"
            val old = before[l.linkId]
            if (old == null || old.alive != l.alive) out += "link $name ${if (l.alive) "up" else "down"}"
            if (l.primary && old?.primary != true) out += "primary link: $name"
        }
        for (l in p.links) if (l.linkId !in now) out += "link ${l.kind.label}#${l.linkId} gone"
    }
}
