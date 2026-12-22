package com.streamwizard.irl.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-374: presets, custom values and the saved range. */
class StreamDelayTest {
    @Test
    fun `1, 2 and 5 s are the presets, any other value is custom`() {
        assertEquals(StreamDelay.Preset.HOME, StreamDelay.preset(1_000))
        assertEquals(StreamDelay.Preset.CITY, StreamDelay.preset(2_000))
        assertEquals(StreamDelay.Preset.REMOTE, StreamDelay.preset(5_000))
        assertEquals(StreamDelay.Preset.CITY, StreamDelay.preset(StreamDelay.DEFAULT_MS))
        for (ms in listOf(800, 1_100, 7_500, 10_000)) assertNull("$ms", StreamDelay.preset(ms))
        assertEquals("Custom: 7.5 s (set under Advanced).", StreamDelay.presetText(7_500))
        assertEquals(StreamDelay.Preset.HOME.hint, StreamDelay.presetText(1_000))
    }

    @Test
    fun `a saved value is clamped to 0_8 to 10 s on the 0_1 s grid`() {
        assertEquals(800..10_000, StreamDelay.RANGE_MS)
        assertEquals(2_000, StreamDelay.normalize(null))
        assertEquals(800, StreamDelay.normalize(0))
        assertEquals(800, StreamDelay.normalize(-5))
        assertEquals(10_000, StreamDelay.normalize(10_001))
        assertEquals(10_000, StreamDelay.normalize(Int.MAX_VALUE))
        assertEquals(7_500, StreamDelay.normalize(7_500))
        assertEquals(7_500, StreamDelay.normalize(7_549))
        assertEquals(7_600, StreamDelay.normalize(7_550))
    }

    @Test
    fun `labels`() {
        assertEquals("2 s", StreamDelay.label(2_000))
        assertEquals("0.8 s", StreamDelay.label(800))
        assertEquals("7.5 s", StreamDelay.label(7_500))
        assertEquals("10 s", StreamDelay.label(10_000))
    }

    @Test
    fun `the in-memory store keeps a normalized value`() {
        val store = InMemoryIngestRegions()
        assertEquals(2_000, store.loadStreamDelayMs())
        store.saveStreamDelayMs(12_345)
        assertEquals(10_000, store.loadStreamDelayMs())
    }
}
