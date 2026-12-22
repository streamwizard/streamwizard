package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.relay.RelayStatus
import com.streamwizard.irl.ui.screens.live.LinkHealthState.DOWN
import com.streamwizard.irl.ui.screens.live.LinkHealthState.UP
import com.streamwizard.irl.ui.screens.live.LinkHealthState.WEAK
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkHealthTest {
    private val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    private val wifi = link.copy(kind = LinkKind.WIFI, alive = true, primary = true, deliveredKbps = 2_100, srttUs = 40_000, rttSamples = 5, videoSharePermille = 600)
    private val cell = link.copy(kind = LinkKind.CELLULAR, alive = true, deliveredKbps = 2_700, srttUs = 60_000, rttSamples = 5, videoSharePermille = 400)

    private fun one(l: SenderLinkStats) = linkHealth(listOf(l)).single()

    @Test
    fun `healthy link maps all fields`() {
        val r = one(wifi.copy(lossPermille = 3, videoSharePermille = 625))
        assertEquals(LinkHealthRow("Wi-Fi", UP, null, 2_100, 40, 0.3, 62.5, true, 3), r)
    }

    @Test
    fun `weak above 2 percent loss or 300 ms rtt, rtt compared in microseconds`() {
        assertEquals(UP, one(cell.copy(lossPermille = 20)).state)
        assertEquals(WEAK, one(cell.copy(lossPermille = 21)).state)
        assertEquals(UP, one(cell.copy(srttUs = 300_000)).state)
        assertEquals(WEAK, one(cell.copy(srttUs = 300_001)).state)
        assertEquals(1, one(cell.copy(lossPermille = 50)).bars)
    }

    @Test
    fun `up link drops to 2 bars above half a percent loss or 150 ms`() {
        assertEquals(3, one(cell.copy(lossPermille = 5)).bars)
        assertEquals(2, one(cell.copy(lossPermille = 6)).bars)
        assertEquals(2, one(cell.copy(srttUs = 151_000)).bars)
    }

    @Test
    fun `no rtt before the first sample, and a stale srtt does not count`() {
        val r = one(cell.copy(rttSamples = 0, srttUs = 900_000))
        assertNull(r.rttMs)
        assertEquals(UP, r.state)
        assertEquals(3, r.bars)
    }

    @Test
    fun `dead link is down with how long, never-answered link is connecting`() {
        val down = one(cell.copy(alive = false, lastRxAgeUs = 42_000_000, lossPermille = 500))
        assertEquals(DOWN, down.state)
        assertEquals("Down 0:42", down.downText)
        assertEquals(0, down.bars)
        val fresh = one(cell.copy(alive = false, lastRxAgeUs = Long.MAX_VALUE))
        assertEquals(DOWN, fresh.state)
        assertEquals(CONNECTING, fresh.downText)
    }

    @Test
    fun `stable order whatever the sender order`() {
        assertEquals(listOf("Wi-Fi", "Cellular"), linkHealth(listOf(cell, wifi)).map { it.label })
    }

    @Test
    fun `status line null when all up or no links`() {
        assertNull(linkStatusLine(linkHealth(listOf(wifi, cell))))
        assertNull(linkStatusLine(emptyList()))
    }

    @Test
    fun `status line wording`() {
        val weakCell = cell.copy(lossPermille = 50)
        val deadWifi = wifi.copy(alive = false, primary = false, lastRxAgeUs = 5_000_000)
        assertEquals("Cellular weak, Wi-Fi carrying the stream", linkStatusLine(linkHealth(listOf(wifi, weakCell))))
        assertEquals("Wi-Fi down, Cellular carrying the stream", linkStatusLine(linkHealth(listOf(deadWifi, cell))))
        assertEquals("Cellular weak", linkStatusLine(linkHealth(listOf(weakCell))))
        assertEquals("Wi-Fi down, Cellular weak", linkStatusLine(linkHealth(listOf(deadWifi, weakCell))))
        assertEquals("No link working", linkStatusLine(linkHealth(listOf(deadWifi, cell.copy(alive = false, lastRxAgeUs = 1)))))
        assertEquals("Connecting", linkStatusLine(linkHealth(listOf(cell.copy(alive = false, lastRxAgeUs = Long.MAX_VALUE)))))
        assertEquals(
            "Cellular connecting, Wi-Fi carrying the stream",
            linkStatusLine(linkHealth(listOf(wifi, cell.copy(alive = false, lastRxAgeUs = Long.MAX_VALUE)))),
        )
    }

    @Test
    fun `carrying lists the primary first`() {
        val eth = link.copy(kind = LinkKind.ETHERNET, alive = true, primary = true)
        val weakCell = cell.copy(lossPermille = 50)
        assertEquals(
            "Cellular weak, USB / Ethernet and Wi-Fi carrying the stream",
            linkStatusLine(linkHealth(listOf(wifi.copy(primary = false), weakCell, eth))),
        )
    }

    @Test
    fun `idle backup is not said to carry the stream`() {
        val idleCell = cell.copy(videoSharePermille = 0)
        val weakWifi = wifi.copy(lossPermille = 50)
        assertEquals("Wi-Fi weak", linkStatusLine(linkHealth(listOf(weakWifi, idleCell))))
        assertEquals("Wi-Fi weak, Cellular carrying the stream", linkStatusLine(linkHealth(listOf(weakWifi, cell))))
    }

    @Test
    fun `a seen kind whose link is gone stays as a down row`() {
        val rows = linkHealth(listOf(cell), setOf(LinkKind.WIFI, LinkKind.CELLULAR))
        assertEquals(listOf("Wi-Fi", "Cellular"), rows.map { it.label })
        assertEquals(DOWN, rows[0].state)
        assertEquals("Down", rows[0].downText)
        assertEquals("Wi-Fi down, Cellular carrying the stream", linkStatusLine(rows))
        assertEquals(1, linkHealth(listOf(cell), setOf(LinkKind.CELLULAR)).size)
    }

    @Test
    fun `pre-live rows are Wi-Fi and cellular, Ready with 3 bars or No network with 0`() {
        fun words(kinds: Set<LinkKind>) = preLiveLinkRows(kinds).map { Triple(it.label, it.word, it.bars) }
        assertEquals(
            listOf(Triple("Wi-Fi", READY, 3), Triple("Cellular", READY, 3)),
            words(setOf(LinkKind.CELLULAR, LinkKind.WIFI)),
        )
        assertEquals(listOf(Triple("Wi-Fi", NO_NETWORK, 0), Triple("Cellular", READY, 3)), words(setOf(LinkKind.CELLULAR)))
        assertEquals(listOf(Triple("Wi-Fi", NO_NETWORK, 0), Triple("Cellular", NO_NETWORK, 0)), words(emptySet()))
        assertEquals(listOf(UP, DOWN), preLiveLinkRows(setOf(LinkKind.WIFI)).map { it.state })
        assertNull("no status line material", linkStatusLine(preLiveLinkRows(setOf(LinkKind.WIFI, LinkKind.CELLULAR))))
    }

    @Test
    fun `pre-live USB or Ethernet row shows only while that network is up`() {
        assertEquals(
            listOf(Triple("Wi-Fi", NO_NETWORK, 0), Triple("Cellular", READY, 3), Triple("USB / Ethernet", READY, 3)),
            preLiveLinkRows(setOf(LinkKind.ETHERNET, LinkKind.CELLULAR)).map { Triple(it.label, it.word, it.bars) },
        )
        assertEquals(2, preLiveLinkRows(setOf(LinkKind.WIFI)).size)
    }

    @Test
    fun `pre-live cellular parked by Android with mobile data on reads Standby, Wi-Fi keeps No network`() {
        fun words(kinds: Set<LinkKind>) = preLiveLinkRows(kinds, cellularStandby = true).map { Triple(it.label, it.word, it.bars) }
        assertEquals(listOf(Triple("Wi-Fi", READY, 3), Triple("Cellular", STANDBY, 0)), words(setOf(LinkKind.WIFI)))
        assertEquals(listOf(Triple("Wi-Fi", NO_NETWORK, 0), Triple("Cellular", STANDBY, 0)), words(emptySet()))
        assertEquals(listOf(Triple("Wi-Fi", READY, 3), Triple("Cellular", READY, 3)), words(setOf(LinkKind.WIFI, LinkKind.CELLULAR)))
    }

    @Test
    fun `the relay row carries the relay phone's carrier and signal`() {
        val relay = cell.copy(linkId = 3, kind = LinkKind.RELAY)
        val st = RelayStatus(cellularUp = true, forwarding = true, carrier = "KPN", signal = 3)
        val rows = linkHealth(listOf(relay, wifi), radios = relayRadio(st))
        assertEquals(listOf("Wi-Fi", RELAY_VIA_PHONE_2), rows.map { it.label })
        assertNull(rows[0].radio)
        assertEquals("KPN · 3 bars", rows[1].radio)
        // No STATUS yet: a plain relay row; the relay knows no carrier or signal.
        assertEquals("Relay", linkHealth(listOf(relay), radios = relayRadio(null)).single().label)
        assertEquals("carrier unknown", relayRadio(st.copy(carrier = " ", signal = null)).getValue(LinkKind.RELAY).text)
    }
}
