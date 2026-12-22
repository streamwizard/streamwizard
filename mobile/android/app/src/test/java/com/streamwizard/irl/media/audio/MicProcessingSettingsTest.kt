package com.streamwizard.irl.media.audio

import org.junit.Assert.assertEquals
import org.junit.Test

class MicProcessingSettingsTest {
    @Test
    fun `defaults are 0 dB and noise reduction off`() {
        assertEquals(MicProcessingSettings(0f, noiseReduction = false), InMemoryMicProcessingStore().load())
    }

    @Test
    fun `settings round-trip through the store`() {
        val store = InMemoryMicProcessingStore()
        val s = MicProcessingSettings(gainDb = -7.5f, noiseReduction = true)
        store.save(s)
        assertEquals(s, store.load())
    }

    @Test
    fun `a stored gain out of range is clamped on read`() {
        assertEquals(20f, InMemoryMicProcessingStore(MicProcessingSettings(gainDb = 99f)).load().gainDb)
        assertEquals(-20f, MicProcessingSettings(gainDb = -99f).validated().gainDb)
        assertEquals(0f, MicProcessingSettings(gainDb = Float.NaN).validated().gainDb)
    }
}
