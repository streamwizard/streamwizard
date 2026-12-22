package com.streamwizard.irl.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureClockTest {

    // Fake clocks: BOOTTIME now = boot, MONOTONIC now = boot - offset (device slept for `offset`).
    private class Fake(var boot: Long, var offsetUs: Long) {
        val ring = TimestampRing(64)
        val logs = mutableListOf<String>()
        fun mapper(fallback: PtsClock = PtsClock.MONOTONIC, ring: TimestampRing? = this.ring) = CaptureTimestampMapper(
            fallback = fallback,
            boottimeNowUs = { boot },
            monotonicNowUs = { boot - offsetUs },
            monotonicToCaptureOffsetNs = { offsetUs * 1_000 },
            sensorBoottimeUs = ring,
            log = { logs += it },
        )
    }

    @Test
    fun `boottime pts pass through`() {
        val f = Fake(boot = 153_000_000_000, offsetUs = 122_000_000_000)
        val m = f.mapper()
        val pts = f.boot - 50_000
        assertEquals(pts, m.toCaptureUs(pts))
        assertEquals(PtsClock.BOOTTIME, m.domain)
        assertEquals(0, m.offsetUs)
    }

    @Test
    fun `monotonic pts after a long sleep get the offset`() {
        val f = Fake(boot = 153_208_000_000, offsetUs = 122_681_000_000) // the S24 numbers
        val m = f.mapper()
        val pts = f.boot - f.offsetUs - 40_000
        assertEquals(f.boot - 40_000, m.toCaptureUs(pts))
        assertEquals(PtsClock.MONOTONIC, m.domain)
        assertEquals(1, f.logs.count { "pts clock" in it })
    }

    @Test
    fun `ambiguous clocks are resolved by an exact sensor timestamp match`() {
        // Never slept for long: the two clocks are 0.5 s apart, so both look plausible.
        val f = Fake(boot = 10_000_000, offsetUs = 500_000)
        val sensorTs = f.boot - 600_000
        f.ring.add(sensorTs)
        val mono = f.mapper(fallback = PtsClock.BOOTTIME)
        assertEquals(sensorTs, mono.toCaptureUs(sensorTs - f.offsetUs)) // encoder pts is monotonic
        assertEquals(PtsClock.MONOTONIC, mono.domain)

        val boot = f.mapper(fallback = PtsClock.MONOTONIC)
        assertEquals(sensorTs, boot.toCaptureUs(sensorTs))
        assertEquals(PtsClock.BOOTTIME, boot.domain)
    }

    @Test
    fun `still ambiguous falls back after a few frames and uses the fallback meanwhile`() {
        val f = Fake(boot = 10_000_000, offsetUs = 500_000)
        val m = f.mapper(fallback = PtsClock.BOOTTIME, ring = null)
        repeat(CaptureTimestampMapper.AMBIGUOUS_LIMIT - 1) {
            assertEquals(null, m.domain)
            m.toCaptureUs(f.boot - 600_000)
        }
        m.toCaptureUs(f.boot - 600_000)
        assertEquals(PtsClock.BOOTTIME, m.domain)
        val mono = f.mapper(fallback = PtsClock.MONOTONIC, ring = null)
        repeat(CaptureTimestampMapper.AMBIGUOUS_LIMIT) { mono.toCaptureUs(f.boot - 600_000) }
        assertEquals(PtsClock.MONOTONIC, mono.domain)
    }

    @Test
    fun `a shrinking re-measured offset never moves capture timestamps backwards`() {
        val f = Fake(boot = 153_000_000, offsetUs = 100_000_000)
        val m = f.mapper()
        var last = Long.MIN_VALUE
        fun frame() {
            val out = m.toCaptureUs(f.boot - f.offsetUs - 30_000)
            assertTrue("$out after $last", out > last)
            last = out
        }
        frame()
        repeat(200) { i ->
            f.boot += 33_333
            if (i == 100) f.offsetUs -= 20_000 // measurement says 20 ms less than before
            frame()
        }
        assertTrue(f.logs.any { "offset moved" in it })
    }

    @Test
    fun `an offset that grows is applied and frames keep increasing`() {
        val f = Fake(boot = 153_000_000, offsetUs = 100_000_000)
        val m = f.mapper()
        var last = m.toCaptureUs(f.boot - f.offsetUs - 30_000)
        repeat(300) {
            f.boot += 33_333
            if (it == 50) f.offsetUs += 5_000 // the device napped for 5 ms
            val out = m.toCaptureUs(f.boot - f.offsetUs - 30_000)
            assertTrue(out > last)
            last = out
        }
        assertEquals(f.offsetUs, m.offsetUs)
    }

    /**
     * One stream, a video restart in the middle (a new encoder and mapper, as PipelineVideo.start
     * makes): frames of [first] then [second] pts clock, 30 fps, 33 ms encode latency. Returns
     * the capture times handed on, which must step one frame at a time across the restart.
     */
    private fun restartAcross(first: (Fake, Long) -> Long, second: (Fake, Long) -> Long): List<Long> {
        val f = Fake(boot = 335_100_000_000, offsetUs = 335_046_696_000) // the S24 of SWIRL-373
        val out = mutableListOf<Long>()
        listOf(f.mapper(fallback = PtsClock.BOOTTIME, ring = null) to first, f.mapper(fallback = PtsClock.BOOTTIME, ring = null) to second)
            .forEach { (m, clock) ->
                repeat(30) {
                    f.boot += 33_333
                    out += m.toCaptureUs(clock(f, f.boot - 33_000))
                }
            }
        return out
    }

    private val boottime: (Fake, Long) -> Long = { _, bootUs -> bootUs }
    private val monotonic: (Fake, Long) -> Long = { f, bootUs -> bootUs - f.offsetUs }

    private fun assertContinuous(ts: List<Long>) = ts.zipWithNext().forEach { (a, b) ->
        assertTrue("capture times jump $a -> $b", b - a in 1..2 * 33_334)
    }

    @Test
    fun `a restart from a boottime encoder to a monotonic one stays on the stream clock`() =
        assertContinuous(restartAcross(boottime, monotonic))

    @Test
    fun `a restart from a monotonic encoder to a boottime one stays on the stream clock`() =
        assertContinuous(restartAcross(monotonic, boottime))

    @Test
    fun `a pts clock that changes after detection is followed`() {
        // SWIRL-373 on the S24: the new encoder's first frame decided MONOTONIC, the rest were BOOTTIME.
        var n = 0
        val firstMonotonic: (Fake, Long) -> Long = { f, bootUs -> if (n++ == 0) monotonic(f, bootUs) else bootUs }
        assertContinuous(restartAcross(boottime, firstMonotonic))
        n = 0
        val firstBoottime: (Fake, Long) -> Long = { f, bootUs -> if (n++ == 0) bootUs else monotonic(f, bootUs) }
        assertContinuous(restartAcross(monotonic, firstBoottime))
    }

    @Test
    fun `the first three frames of each mapper log their raw pts`() {
        val f = Fake(boot = 153_208_000_000, offsetUs = 122_681_000_000)
        val m = f.mapper()
        val pts = f.boot - 45_000
        f.ring.add(pts)
        f.ring.add(pts + f.offsetUs + 37) // the camera's own MONOTONIC offset is a few µs off ours
        repeat(4) { m.toCaptureUs(pts) }
        val raw = f.logs.filter { it.startsWith("encoder raw pts") }
        assertEquals(3, raw.size)
        val monoAgeMs = (f.boot - f.offsetUs - pts) / 1_000
        assertEquals(
            "encoder raw pts #1 $pts us, age boottime 45 ms, age monotonic $monoAgeMs ms, " +
                "in sensor ring: pts nearest 0 us, pts+offset nearest 37 us",
            raw[0],
        )
        assertTrue(raw[2].startsWith("encoder raw pts #3 "))
        fun lastRaw() = f.logs.last { it.startsWith("encoder raw pts #1 ") }
        f.mapper(ring = null).toCaptureUs(pts)
        assertTrue(lastRaw().endsWith("in sensor ring: ring n/a"))
        f.mapper(ring = TimestampRing(4)).toCaptureUs(pts)
        assertTrue(lastRaw().endsWith("in sensor ring: ring empty"))
    }

    @Test
    fun `nearest ring distance`() {
        val ring = TimestampRing(2)
        assertEquals(null, ring.nearestDistance(5))
        ring.add(100)
        ring.add(200)
        assertEquals(30L, ring.nearestDistance(170))
        assertEquals(10L, ring.nearestDistance(90))
        ring.add(300) // overwrites 100
        assertEquals(110L, ring.nearestDistance(90))
    }

    @Test
    fun `a change hidden by the rate limit is summed up once the window is over`() {
        // Logged "changed to BOOTTIME", then within 10 s a switch to MONOTONIC that stays.
        val f = Fake(boot = 153_208_000_000, offsetUs = 122_681_000_000)
        val m = f.mapper(ring = null)
        m.toCaptureUs(f.boot - f.offsetUs - 40_000) // decides MONOTONIC
        m.toCaptureUs(f.boot - 40_000) // changed to BOOTTIME, logged
        repeat(10) {
            f.boot += 1_000_000
            assertEquals(f.boot - 40_000, m.toCaptureUs(f.boot - f.offsetUs - 40_000))
        }
        assertEquals(1, f.logs.count { "changed" in it })
        assertEquals(
            "encoder pts clock is MONOTONIC, offset 122681000 ms (1 changes not logged since the last line)",
            f.logs.last(),
        )
        repeat(3) { m.toCaptureUs(f.boot - f.offsetUs) }
        assertEquals(1, f.logs.count { it.startsWith("encoder pts clock is ") })
    }

    @Test
    fun `alternating pts clocks log one change line per window and still map every frame`() {
        val f = Fake(boot = 153_208_000_000, offsetUs = 122_681_000_000)
        val m = f.mapper(ring = null)
        repeat(20) { i ->
            f.boot += 33_000
            val pts = if (i % 2 == 0) f.boot - 40_000 else f.boot - f.offsetUs - 40_000
            assertEquals(f.boot - 40_000, m.toCaptureUs(pts))
        }
        assertEquals(PtsClock.MONOTONIC, m.domain)
        assertEquals(listOf("encoder pts clock changed to MONOTONIC, offset 122681000 ms"), f.logs.filter { "changed" in it })
        f.boot += CaptureTimestampMapper.CHANGE_LOG_WINDOW_US
        assertEquals(f.boot - 40_000, m.toCaptureUs(f.boot - 40_000))
        assertEquals(
            "encoder pts clock changed to BOOTTIME, offset 0 ms (18 more changes not logged since the last line)",
            f.logs.last(),
        )
    }

    @Test
    fun `close clocks never switch a decided pts clock`() {
        // 1 s apart: a BOOTTIME frame 2.5 s late looks 1.5 s old on MONOTONIC only; it stays BOOTTIME.
        val f = Fake(boot = 10_000_000, offsetUs = 1_000_000)
        val m = f.mapper(ring = null)
        m.toCaptureUs(f.boot - 50_000)
        assertEquals(PtsClock.BOOTTIME, m.domain)
        val late = f.boot - 2_500_000
        assertEquals(late, m.toCaptureUs(late))
        assertEquals(PtsClock.BOOTTIME, m.domain)
    }

    @Test
    fun `offset measurement uses the tightest bracket`() {
        // reference reads: (0,100) (1000,1010) (2000,2300); target = reference midpoint + 500 in the tight one.
        val refs = ArrayDeque(listOf(0L, 100L, 1_000L, 1_010L, 2_000L, 2_300L))
        val targets = ArrayDeque(listOf(9_999L, 1_505L, 9_999L))
        val offset = measureClockOffsetNs(target = { targets.removeFirst() }, reference = { refs.removeFirst() }, samples = 3)
        assertEquals(500, offset)
    }
}

class SensorTimestampCheckTest {

    private fun frame(type: FrameType, ts: Long) = EncodedFrame(type, VideoCodec.HEVC, ts, java.nio.ByteBuffer.allocate(1))

    @Test
    fun `frames are matched against recent sensor timestamps after shifting the sensor clock to the capture clock`() {
        val ring = TimestampRing(2)
        listOf(100L, 133L, 166L).forEach(ring::add) // 100 falls out
        val check = SensorTimestampCheck(ring) { 1_000 }
        check.onFrame(frame(FrameType.CONFIG, 1_133))
        check.onFrame(frame(FrameType.KEY, 1_133))
        check.onFrame(frame(FrameType.DELTA, 1_166))
        check.onFrame(frame(FrameType.DELTA, 1_100))
        assertEquals(3, check.checked)
        assertEquals(2, check.matched)
    }
}
