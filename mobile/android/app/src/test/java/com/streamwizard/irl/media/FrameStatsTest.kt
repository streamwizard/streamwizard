package com.streamwizard.irl.media

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FrameStatsTest {

    @Test
    fun `30 fps at 25 kB per frame is 30 fps and 6 Mbit per second`() {
        val r = RollingRate()
        repeat(90) { r.add(it * 1_000_000L / 30, 25_000) }
        assertEquals(30.0, r.fps, 0.01)
        assertEquals(6_000_000.0, r.bitrateBps.toDouble(), 100.0)
    }

    @Test
    fun `frames older than the window drop out`() {
        val r = RollingRate(windowUs = 1_000_000)
        r.add(0, 1_000)
        r.add(500_000, 1_000)
        r.add(1_000_000, 1_000) // the frame at 0 is exactly one window old: out
        assertEquals(2.0, r.fps, 0.0)
        assertEquals(16_000, r.bitrateBps)
        r.add(3_000_000, 500)
        // One frame left: no interval to measure a rate from.
        assertEquals(0.0, r.fps, 0.0)
        assertEquals(0, r.bitrateBps)
    }

    @Test
    fun `frame stats count types and skip config frames in the rate`() {
        val stats = FrameStats()
        fun frame(type: FrameType, ts: Long, size: Int) =
            EncodedFrame(type, VideoCodec.HEVC, ts, ByteBuffer.allocate(size))
        assertNull(stats.snapshot().lastKeyframeTsUs)
        stats.onFrame(frame(FrameType.CONFIG, 0, 40))
        stats.onFrame(frame(FrameType.KEY, 0, 1_000))
        stats.onFrame(frame(FrameType.DELTA, 33_333, 100))
        stats.onFrame(frame(FrameType.CONFIG, 66_666, 40))
        stats.onFrame(frame(FrameType.KEY, 66_666, 900))
        val s = stats.snapshot()
        assertEquals(3, s.frames)
        assertEquals(2, s.keyframes)
        assertEquals(2, s.configs)
        assertEquals(2_080, s.bytes)
        assertEquals(66_666L, s.lastKeyframeTsUs)
        // Key at 0, delta at 33 ms, key at 67 ms: two intervals over 66.7 ms.
        assertEquals(30.0, s.fps, 0.01)
        assertEquals((100 + 900) * 8L * 1_000_000 / 66_666, s.bitrateBps)
    }

    @Test
    fun `steady 30 fps reads 30, not 31 (S24 Camera test showed 31_0)`() {
        val r = RollingRate()
        // The S24's real spacing: 33.319 ms (30.01 fps), so 31 frames fit in one second.
        repeat(300) { r.add(it * 33_319L, 20_000) }
        assertEquals(30.01, r.fps, 0.01)
        assertEquals(4_800_000.0, r.bitrateBps.toDouble(), 5_000.0)
    }

    @Test
    fun `frame stats track the longest gap between pictures, not configs or audio`() {
        val stats = FrameStats()
        fun frame(type: FrameType, ts: Long) =
            EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, ByteBuffer.allocate(10))
        stats.onFrame(frame(FrameType.KEY, 0))
        assertEquals(0L, stats.snapshot().maxFrameGapUs)
        stats.onFrame(frame(FrameType.DELTA, 33_333))
        stats.onFrame(frame(FrameType.AUDIO, 200_000))
        stats.onFrame(frame(FrameType.CONFIG, 250_000))
        // A preview reconfiguration: 250 ms without pictures.
        stats.onFrame(frame(FrameType.KEY, 283_333))
        stats.onFrame(frame(FrameType.DELTA, 316_666))
        stats.onFrame(frame(FrameType.DELTA, 416_666)) // exactly 100 ms: counts as long
        val s = stats.snapshot()
        assertEquals(250_000L, s.maxFrameGapUs)
        assertEquals(2L, s.longFrameGaps)
    }
}
