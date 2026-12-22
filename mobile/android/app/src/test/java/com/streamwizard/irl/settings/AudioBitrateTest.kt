package com.streamwizard.irl.settings

import org.junit.Assert.assertEquals
import org.junit.Test

class AudioBitrateTest {

    @Test
    fun `steps are 96, 128 and 160 kbps with 128 by default`() {
        assertEquals(listOf(96, 128, 160), AudioBitrate.STEPS_KBPS)
        assertEquals(128, AudioBitrate.DEFAULT_KBPS)
        assertEquals("160 kbps", AudioBitrate.label(160))
    }

    @Test
    fun `a missing or unknown stored value reads as the default`() {
        assertEquals(128, AudioBitrate.normalize(null))
        assertEquals(96, AudioBitrate.normalize(96))
        assertEquals(160, AudioBitrate.normalize(160))
        assertEquals(128, AudioBitrate.normalize(192))
        assertEquals(128, AudioBitrate.normalize(-1))
        assertEquals(128, InMemoryAudioBitrate(64).loadKbps())
    }

    @Test
    fun `data use per hour counts the chosen audio bitrate`() {
        // (6000 + 160) kbit/s x 1.08 x 3600 s / 8 = 2.99 GB.
        assertEquals(2.994, MaxVideoBitrate.gigabytesPerHour(6_000, 160), 0.001)
    }
}
