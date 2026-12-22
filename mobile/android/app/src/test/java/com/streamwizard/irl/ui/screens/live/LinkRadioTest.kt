package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.PeerRadio
import com.streamwizard.irl.net.RadioReport
import com.streamwizard.irl.net.SenderLinkStats
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkRadioTest {
    private val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    private val wifi = link.copy(kind = LinkKind.WIFI, alive = true, primary = true, deliveredKbps = 2_100, srttUs = 40_000, rttSamples = 5, videoSharePermille = 600)
    private val cell = link.copy(kind = LinkKind.CELLULAR, alive = true, deliveredKbps = 2_700, srttUs = 60_000, rttSamples = 5, videoSharePermille = 400)
    private val both = RadioReport(peer = PeerRadio("Vodafone", 4), own = PeerRadio("KPN", 1))

    @Test
    fun `radio text and map`() {
        assertEquals("KPN · 4 bars", radioText(PeerRadio("KPN", 4)))
        assertEquals("KPN · 1 bar", radioText(PeerRadio("KPN", 1)))
        assertEquals(
            mapOf(LinkKind.WIFI to LinkRadio("Vodafone · 4 bars", WIFI_VIA_PHONE_2), LinkKind.CELLULAR to LinkRadio("KPN · 1 bar")),
            linkRadios(both),
        )
        assertTrue(linkRadios(RadioReport()).isEmpty())
    }

    @Test
    fun `phone 2 without a carrier still labels the wifi row`() {
        assertEquals("no carrier", radioText(PeerRadio("", 3)))
        val rows = linkHealth(listOf(cell, wifi), radios = linkRadios(RadioReport(peer = PeerRadio("", 0), own = PeerRadio("Odido", 2))))
        assertEquals(listOf(WIFI_VIA_PHONE_2, "Cellular"), rows.map { it.label })
        assertEquals(listOf("no carrier", "Odido · 2 bars"), rows.map { it.radio })
    }

    @Test
    fun `live rows get the wifi via phone 2 label and carrier lines, rest unchanged`() {
        val plain = linkHealth(listOf(cell, wifi))
        val rows = linkHealth(listOf(cell, wifi), radios = linkRadios(both))
        assertEquals(listOf(WIFI_VIA_PHONE_2, "Cellular"), rows.map { it.label })
        assertEquals(listOf("Vodafone · 4 bars", "KPN · 1 bar"), rows.map { it.radio })
        assertEquals(plain.map { it.copy(label = "", radio = null) }, rows.map { it.copy(label = "", radio = null) })
        // Link-quality bars stay their own (0..3).
        assertEquals(plain.map { it.bars }, rows.map { it.bars })
    }

    @Test
    fun `only own carrier keeps the wifi label plain, gone rows get radio too`() {
        val rows = linkHealth(listOf(wifi), seen = setOf(LinkKind.CELLULAR), radios = linkRadios(RadioReport(own = PeerRadio("KPN", 3))))
        assertEquals(listOf("Wi-Fi", "Cellular"), rows.map { it.label })
        assertNull(rows[0].radio)
        assertEquals("KPN · 3 bars", rows[1].radio)
    }

    @Test
    fun `pre-live rows take radios`() {
        val rows = preLiveLinkRows(setOf(LinkKind.WIFI), radios = linkRadios(both))
        assertEquals(listOf(WIFI_VIA_PHONE_2, "Cellular"), rows.map { it.label })
        assertEquals(listOf(READY, NO_NETWORK), rows.map { it.word })
        assertEquals(listOf("Vodafone · 4 bars", "KPN · 1 bar"), rows.map { it.radio })
        assertEquals(listOf<String?>(null, null), preLiveLinkRows(setOf(LinkKind.WIFI)).map { it.radio })
    }

    @Test
    fun `status line names the relayed wifi`() {
        val rows = linkHealth(listOf(wifi, cell.copy(lossPermille = 50)), radios = linkRadios(both))
        assertEquals("Cellular weak, $WIFI_VIA_PHONE_2 carrying the stream", linkStatusLine(rows))
    }
}
