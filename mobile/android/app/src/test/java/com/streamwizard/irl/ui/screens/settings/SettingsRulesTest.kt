package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-368: the quality presets and the link sliders' grid, all-off warning and Ethernet row. */
class SettingsRulesTest {
    @Test
    fun `quality presets map to 3, 6 and 8 Mbit per s and the other steps are custom`() {
        assertEquals(QualityPreset.LOW, QualityPreset.of(3_000))
        assertEquals(QualityPreset.MEDIUM, QualityPreset.of(6_000))
        assertEquals(QualityPreset.HIGH, QualityPreset.of(8_000))
        assertNull(QualityPreset.of(2_000))
        assertNull(QualityPreset.of(4_000))
        assertTrue(qualityText(4_000, 128).startsWith("Custom: 4 Mbit/s (set under Advanced)."))
        assertFalse(qualityText(6_000, 128).contains("Custom"))
        assertTrue(qualityText(6_000, 128), qualityText(6_000, 128).contains("Medium 3.0 GB"))
    }

    @Test
    fun `link limits snap to 10 percent steps inside 0 to 100`() {
        assertEquals(100, LinkLimits.MAX)
        assertEquals(30, snapLinkLimit(34f))
        assertEquals(40, snapLinkLimit(35f))
        assertEquals(0, snapLinkLimit(0.4f))
        assertEquals(100, snapLinkLimit(99.6f))
        assertEquals(100, snapLinkLimit(104f))
        assertEquals(0, snapLinkLimit(-3f))
    }

    @Test
    fun `the warning shows only when every shown link is off`() {
        val off = LinkLimits().with(LinkTransport.WIFI, 0).with(LinkTransport.CELLULAR, 0)
        assertTrue("no Ethernet on the phone: Wi-Fi and mobile off is all off", allLinksOff(off, shownLinks(off, ethernetAvailable = false)))
        assertFalse("Ethernet up and not limited", allLinksOff(off, shownLinks(off, ethernetAvailable = true)))
        assertFalse(allLinksOff(off.with(LinkTransport.WIFI, 10), shownLinks(off, ethernetAvailable = false)))
    }

    @Test
    fun `the Ethernet slider shows when Ethernet is up or its limit was changed`() {
        val none = LinkLimits()
        assertEquals(listOf(LinkTransport.WIFI, LinkTransport.CELLULAR), shownLinks(none, ethernetAvailable = false))
        val withEthernet = listOf(LinkTransport.WIFI, LinkTransport.CELLULAR, LinkTransport.ETHERNET)
        assertEquals(withEthernet, shownLinks(none, ethernetAvailable = true))
        assertEquals(withEthernet, shownLinks(none.with(LinkTransport.ETHERNET, 50), ethernetAvailable = false))
        // The relay link (SWIRL-72) only with a saved limit.
        assertEquals(LinkTransport.entries, shownLinks(none.with(LinkTransport.RELAY, 50), ethernetAvailable = true))
    }
}
