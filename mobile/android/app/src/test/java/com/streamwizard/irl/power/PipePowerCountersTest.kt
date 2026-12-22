package com.streamwizard.irl.power

import com.streamwizard.irl.media.PtsClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PipePowerCountersTest {
    @Test
    fun `rates - per second, one decimal below 100, reset reads 0`() {
        val keys = listOf("cam_fps", "venc_Bps", "kf_req", "back")
        val prev = longArrayOf(0, 1_000, 5, 10)
        val now = longArrayOf(300, 7_501_000, 6, 4)
        assertEquals("cam_fps=30.0 venc_Bps=750000 kf_req=0.1 back=0", ratesLine(keys, prev, now, 10_000))
        assertEquals("0", rateText(5, 0))
        assertEquals("29.9", rateText(299, 10_000))
    }

    @Test
    fun `percentiles - nearest rank`() {
        val v = IntArray(100) { it + 1 }
        assertEquals(50, percentile(v, 100, 50))
        assertEquals(95, percentile(v, 100, 95))
        assertEquals(7, percentile(intArrayOf(7), 1, 95))
        assertNull(percentile(v, 0, 50))
    }

    @Test
    fun `counters and latency - samples only on a known clock, drained sorted`() {
        val out = IntArray(1024)
        PipePowerCounters.drainLatency(out)
        val before = LongArray(PipeCount.entries.size).also(PipePowerCounters::snapshot)
        PipePowerCounters.videoFrame(1000, 30_000, PtsClock.BOOTTIME)
        PipePowerCounters.videoFrame(500, 10_000, PtsClock.BOOTTIME)
        PipePowerCounters.videoFrame(500, 99_000, null)
        val after = LongArray(PipeCount.entries.size).also(PipePowerCounters::snapshot)
        assertEquals(3L, after[PipeCount.VIDEO_FRAMES.ordinal] - before[PipeCount.VIDEO_FRAMES.ordinal])
        assertEquals(2000L, after[PipeCount.VIDEO_BYTES.ordinal] - before[PipeCount.VIDEO_BYTES.ordinal])
        assertEquals(2, PipePowerCounters.drainLatency(out))
        assertEquals(10_000, out[0])
        assertEquals(30_000, out[1])
        assertEquals(0, PipePowerCounters.drainLatency(out))
        assertEquals(PtsClock.BOOTTIME, PipePowerCounters.latencyClock)
    }

    @Test
    fun `latency buffer is capped when nothing drains it`() {
        val out = IntArray(2048)
        PipePowerCounters.drainLatency(out)
        repeat(3000) { PipePowerCounters.videoFrame(1, 5_000, PtsClock.BOOTTIME) }
        assertEquals(1024, PipePowerCounters.drainLatency(out))
        assertEquals(0, PipePowerCounters.drainLatency(out))
    }

    @Test
    fun `sender snapshot is cleared only by its own hook`() {
        val mine: () -> Map<String, Long> = { emptyMap() }
        val newer: () -> Map<String, Long> = { emptyMap() }
        PipePowerCounters.senderSnapshot = newer
        PipePowerCounters.clearSenderSnapshot(mine)
        assertEquals(newer, PipePowerCounters.senderSnapshot)
        PipePowerCounters.clearSenderSnapshot(newer)
        assertNull(PipePowerCounters.senderSnapshot)
    }

    @Test
    fun `sender line - rates, keys sorted, new keys from zero`() {
        // b is new since the last sample: left out, never a spike from zero.
        assertEquals("a=1.0", senderLine(mapOf("a" to 10L), mapOf("b" to 5L, "a" to 20L), 10_000))
        assertEquals("a=1.0 b=0.5", senderLine(mapOf("a" to 10L, "b" to 0L), mapOf("b" to 5L, "a" to 20L), 10_000))
    }
}
