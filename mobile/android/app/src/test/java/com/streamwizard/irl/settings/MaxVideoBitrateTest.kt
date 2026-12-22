package com.streamwizard.irl.settings

import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.WhenAlone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MaxVideoBitrateTest {

    @Test
    fun `steps for 1080p30 with 6 Mbit per s by default`() {
        assertEquals(listOf(2_000, 3_000, 4_000, 6_000, 8_000), MaxVideoBitrate.STEPS_KBPS)
        assertEquals(6_000, MaxVideoBitrate.DEFAULT_KBPS)
        assertEquals(8_000, MaxVideoBitrate.HIGHEST_KBPS)
    }

    @Test
    fun `a stored value that is not a step falls back to the default`() {
        assertEquals(6_000, MaxVideoBitrate.normalize(null))
        assertEquals(3_000, MaxVideoBitrate.normalize(3_000))
        assertEquals(6_000, MaxVideoBitrate.normalize(5_000))
        assertEquals(6_000, MaxVideoBitrate.normalize(-1))
    }

    @Test
    fun `data use per hour counts video, audio and the wire overhead`() {
        // (6000 + 128) kbit/s x 1.08 x 3600 s / 8 = 2.98 GB.
        assertEquals(2.978, MaxVideoBitrate.gigabytesPerHour(6_000), 0.001)
        assertEquals("up to about 3.0 GB per hour", MaxVideoBitrate.dataUseText(6_000))
        assertEquals("up to about 1.0 GB per hour", MaxVideoBitrate.dataUseText(2_000))
        assertEquals("up to about 4.0 GB per hour", MaxVideoBitrate.dataUseText(8_000))
        assertEquals("6 Mbit/s", MaxVideoBitrate.label(6_000))
        assertEquals("2.5 Mbit/s", MaxVideoBitrate.label(2_500))
    }

    @Test
    fun `the in-memory store keeps what was saved`() {
        val s = InMemoryStreamSettings()
        assertNull(s.loadMaxBitrateKbps())
        s.saveMaxBitrateKbps(4_000)
        assertEquals(4_000, s.loadMaxBitrateKbps())
    }

    @Test
    fun `link limits are saved by transport and read back, clamped`() {
        val stored = mutableMapOf<String, Int>()
        assertNull(LinkLimitsPrefs.fromEntries { stored[it] })
        val l = LinkLimits().with(LinkTransport.CELLULAR, 0).with(LinkTransport.WIFI, 40).copy(whenAlone = WhenAlone.KEEP_LIMIT)
        stored += LinkLimitsPrefs.toEntries(l)
        assertEquals(setOf("link_limit_wifi", "link_limit_cellular", "link_limit_ethernet", "link_limit_relay", "link_limit_when_alone"), stored.keys)
        assertEquals(l, LinkLimitsPrefs.fromEntries { stored[it] })
        // Bad stored values: clamped, an unknown choice is the default.
        stored["link_limit_wifi"] = 250
        stored["link_limit_when_alone"] = 9
        stored.remove("link_limit_ethernet")
        val back = LinkLimitsPrefs.fromEntries { stored[it] }!!
        assertEquals(100, back.limit(LinkTransport.WIFI))
        assertEquals(100, back.limit(LinkTransport.ETHERNET))
        assertEquals(WhenAlone.USE_FULLY, back.whenAlone)
    }
}
