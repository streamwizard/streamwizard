package com.streamwizard.irl.stream

import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.UplinkState
import java.util.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The event log's bitrate summary (SWIRL-342), through [StreamEventDiff] on a fake clock. */
class BitrateEventSummaryTest {
    private var now = 0L
    private val trace = mutableListOf<String>()
    private val diff = StreamEventDiff(monotonicMs = { now }, trace = { trace += it }).also { it.next(StreamState()) }

    private fun live(kbps: Int) =
        StreamState(phase = StreamPhase.STREAMING, uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED, bitrateTargetKbps = kbps))

    /** The bitrate lines of a snapshot at [ms] with target [kbps]. */
    private fun at(ms: Long, kbps: Int): List<String> {
        now = ms
        return diff.next(live(kbps)).filter { it.startsWith("bitrate") }
    }

    @Test
    fun `a 20 percent cut at once, other steps in one line a minute with min and max, the app log gets every change`() {
        assertEquals(listOf("bitrate: 6000 kbit/s"), at(0, 6_000))
        assertEquals(emptyList<String>(), at(10_000, 5_500))
        assertEquals(emptyList<String>(), at(20_000, 5_400))
        assertEquals(listOf("bitrate cut: 6000 -> 4500 kbit/s"), at(25_000, 4_500))
        assertEquals("a second cut in the window is written too", listOf("bitrate cut: 4500 -> 3000 kbit/s"), at(30_000, 3_000))
        assertEquals(emptyList<String>(), at(50_000, 3_200))
        assertEquals("a window with a cut has no summary", emptyList<String>(), at(60_000, 3_200))
        assertEquals("a rise is never a cut", emptyList<String>(), at(90_000, 3_400))
        assertEquals(listOf("bitrate: 3400 kbit/s (min 3000, max 3400 over 90 s)"), at(120_000, 3_400))
        assertEquals(emptyList<String>(), at(150_000, 3_300))
        assertEquals("jitter under 10 %: no line", emptyList<String>(), at(180_000, 3_350))
        assertEquals(emptyList<String>(), at(185_000, 2_900))
        now = 190_000
        assertEquals(listOf("stream: idle", "bitrate: 2900 kbit/s (min 2900, max 3400 over 70 s)"), diff.next(StreamState()))
        assertEquals(listOf(6_000, 5_500, 5_400, 4_500, 3_000, 3_200, 3_400, 3_300, 3_350, 2_900).map { "bitrate: $it kbit/s" }, trace)
        // A new stream starts with its own first line.
        assertEquals(listOf("bitrate: 6000 kbit/s"), at(200_000, 6_000))
    }

    @Test
    fun `every cut of 20 percent or more is written at once, two in one window too`() {
        assertEquals(listOf("bitrate: 5000 kbit/s"), at(0, 5_000))
        assertEquals(listOf("bitrate cut: 5000 -> 3500 kbit/s"), at(5_000, 3_500))
        assertEquals(listOf("bitrate cut: 3500 -> 800 kbit/s"), at(10_000, 800))
    }

    @Test
    fun `a link that never settles writes at most one summary a minute plus its cuts for 2 h`() {
        val rnd = Random(342)
        var kbps = 6_000
        var fed: Int? = null
        var changes = 0
        val lines = mutableListOf<String>()
        for (s in 0 until 2 * 3_600) {
            // A new target every 2 s, up to 15 % up or down.
            if (s % 2 == 0) kbps = (kbps * (0.85 + rnd.nextDouble() * 0.3)).toInt().coerceIn(1_000, 8_000)
            if (kbps != fed) changes++
            fed = kbps
            lines += at(s * 1_000L, kbps)
        }
        assertEquals("every change in the app log", changes, trace.size)
        val cuts = lines.count { it.startsWith("bitrate cut:") }
        assertTrue("cuts still show: $lines", cuts > 0)
        assertTrue("${lines.size - cuts} summaries", lines.size - cuts <= 2 * 60 + 1)
        // About 1 % of the changes, against a line per 10 % step before (SWIRL-342).
        assertTrue("${lines.size} bitrate lines for $changes changes", lines.size <= 2 * 2 * 60)
    }
}
