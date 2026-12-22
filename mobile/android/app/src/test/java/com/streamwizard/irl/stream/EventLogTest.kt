package com.streamwizard.irl.stream

import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.UplinkState
import java.io.File
import java.nio.file.Files
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EventLogTest {

    private val secrets = listOf(
        "sk_live_${"9f8e7d6c5b4a39281706"}",
        "s3ss10nS3cretValue",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        "refreshTok3nAbc123XYZ",
        "pa55phrase0utput",
        "outKey42xyz",
        "203.0.113.7",
    )

    private val secretLines = listOf(
        "stream key streamKey=sk_live_${"9f8e7d6c5b4a39281706"} accepted",
        "session_secret: s3ss10nS3cretValue",
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        """{"access_token":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl","refresh_token":"refreshTok3nAbc123XYZ"}""",
        "output srt://203.0.113.7:9000?streamid=#!::r=live,s=abc&passphrase=pa55phrase0utput",
        "rtmp push key=outKey42xyz",
        """settings {"token":"refreshTok3nAbc123XYZ"}""",
        "multi\nline token=refreshTok3nAbc123XYZ",
    )

    private fun tempLog(clock: () -> Long = { 0L }): Pair<File, EventLog> {
        val file = File(Files.createTempDirectory("eventlog").toFile(), EventLog.FILE_NAME)
        return file to EventLog(file, io = Runnable::run, clock = clock)
    }

    private fun assertNoSecret(text: String) {
        for (s in secrets) assertFalse("leaked $s in: $text", text.contains(s))
    }

    @Test
    fun `stored lines and diagnostics contain no secret`() {
        val (file, log) = tempLog()
        secretLines.forEach(log::add)
        val stored = log.lines.value
        assertEquals(secretLines.size, stored.size)
        stored.forEach(::assertNoSecret)
        assertNoSecret(file.readText())
        // Raw lines (e.g. an older file) are redacted again on output.
        val diag = EventLogFormat.diagnosticsText(listOf("app: 1.0", "device: Test Phone"), stored + secretLines)
        assertNoSecret(diag)
        assertTrue(diag.contains("device: Test Phone"))
        assertTrue(diag.contains("rtmp push key=<redacted>"))
    }

    @Test
    fun `line format is local time with millis`() {
        assertEquals("13:04:05.678 sender: connected", EventLogFormat.line(47_045_678L, "sender: connected", TimeZone.getTimeZone("UTC")))
    }

    @Test
    fun `keeps the last 5000 lines, appends, trims the file past twice the max and reloads`() {
        val max = EventLogFormat.MAX_LINES
        assertEquals(5000, max)
        val (file, log) = tempLog()
        repeat(max + 20) { log.add("event $it") }
        val lines = log.lines.value
        assertEquals(max, lines.size)
        assertTrue(lines.first().endsWith("event 20"))
        assertTrue(lines.last().endsWith("event ${max + 19}"))
        // Appended, not rewritten: the file holds every line until it passes 2x the max.
        assertEquals(max + 20, file.readLines().size)
        repeat(max - 20) { log.add("more $it") }
        assertEquals(2 * max, file.readLines().size)
        log.add("one past")
        val trimmed = file.readLines()
        assertEquals(max, trimmed.size)
        assertTrue(trimmed.last().endsWith("one past"))
        assertEquals(log.lines.value, trimmed)

        // Restart: the saved lines come back, a new one goes after them, still capped.
        val again = EventLog(file, io = Runnable::run)
        again.add("after restart")
        assertEquals(max, again.lines.value.size)
        assertTrue(again.lines.value.last().endsWith("after restart"))
        assertEquals(trimmed.drop(1) + again.lines.value.last(), again.lines.value)
        assertEquals(max + 1, file.readLines().size)
    }

    @Test
    fun `an old file over twice the max is trimmed on load`() {
        val (file, _) = tempLog()
        file.writeText((1..2 * EventLogFormat.MAX_LINES + 5).joinToString("\n", postfix = "\n") { "00:00:00.000 old $it" })
        val log = EventLog(file, io = Runnable::run)
        assertEquals(EventLogFormat.MAX_LINES, log.lines.value.size)
        assertEquals(EventLogFormat.MAX_LINES, file.readLines().size)
        assertTrue(file.readLines().last().endsWith("old ${2 * EventLogFormat.MAX_LINES + 5}"))
    }

    @Test
    fun `time range anchors on the last line and counts back over midnight`() {
        val utc = TimeZone.getTimeZone("UTC")
        val day = 86_400_000L
        val lines = listOf("23:59:58.000 a", "23:59:59.500 b", "00:00:01.000 c")
        // Now is 00:05:00 on day 10: the last line was 4 min earlier, the first 3 s before that, on day 9.
        val now = 10 * day + 300_000L
        val last = 10 * day + 1_000L
        assertEquals((last - 3_000L) to last, EventLogFormat.timeRange(lines, now, utc))
        // The last line later in the day than now: it was yesterday.
        assertEquals((9 * day + 82_800_000L) to (9 * day + 82_800_000L), EventLogFormat.timeRange(listOf("23:00:00.000 x"), now, utc))
        // A time zone shifts the time of day of now, not the gaps.
        val plus1 = TimeZone.getTimeZone("GMT+01:00")
        assertEquals((last - 3_000L - 3_600_000L) to (last - 3_600_000L), EventLogFormat.timeRange(lines, now, plus1))
        assertEquals(null, EventLogFormat.timeRange(emptyList(), 5L))
    }

    @Test
    fun `diff logs changes only, the bitrate summarised`() {
        val diff = StreamEventDiff(monotonicMs = { 0L })
        fun live(state: UplinkState, kbps: Int, recovery: RecoveryState = RecoveryState.NONE) = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = state, bitrateTargetKbps = kbps),
            recovery = recovery,
        )
        assertEquals(emptyList<String>(), diff.next(StreamState())) // first snapshot is the baseline
        assertEquals(listOf("stream: streaming", "sender: connected", "bitrate: 6000 kbit/s"), diff.next(live(UplinkState.CONNECTED, 6_000)))
        assertEquals(emptyList<String>(), diff.next(live(UplinkState.CONNECTED, 6_000)))
        assertEquals(emptyList<String>(), diff.next(live(UplinkState.CONNECTED, 5_500)))
        // A step: in the window's summary ([BitrateEventSummaryTest]), not a line of its own (SWIRL-342).
        assertEquals(emptyList<String>(), diff.next(live(UplinkState.CONNECTED, 5_400)))
        // Forced reconnect.
        assertEquals(
            listOf("sender: disconnected", "recovery: reconnecting: new session"),
            diff.next(live(UplinkState.DISCONNECTED, 5_400, RecoveryState.NEW_SESSION)),
        )
        assertEquals(listOf("sender: connected", "recovery: done"), diff.next(live(UplinkState.CONNECTED, 5_400)))
        assertEquals(listOf("stream: idle", "bitrate: 5400 kbit/s (min 5400, max 6000 over 0 s)"), diff.next(StreamState()))
    }
}
