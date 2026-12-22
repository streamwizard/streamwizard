package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-357 spike: one line per toggle with the longest gap, counted from the frame before it. */
class FrameGapProbeTest {
    @Test
    fun `gap from the frame before the toggle, logged once after the window`() {
        val lines = mutableListOf<String>()
        val probe = FrameGapProbe("plain on", startUs = 1_000_000, lastUs = 990_000, windowUs = 1_000_000) { lines += it }
        assertFalse(probe.onFrame(1_400_000)) // 410 ms gap across the toggle
        assertFalse(probe.onFrame(1_433_000))
        assertTrue(probe.onFrame(2_000_000)) // 567 ms: the longest, window over
        assertEquals(listOf("plain on: longest main frame gap 567 ms (3 frames in 1000 ms after the toggle)"), lines)
    }

    @Test
    fun `no frame before the toggle - the first one sets no gap`() {
        val lines = mutableListOf<String>()
        val probe = FrameGapProbe("session off", startUs = 0, lastUs = null, windowUs = 50_000) { lines += it }
        assertFalse(probe.onFrame(33_000))
        assertTrue(probe.onFrame(66_000))
        assertEquals("session off: longest main frame gap 33 ms (2 frames in 66 ms after the toggle)", lines.single())
    }
}
