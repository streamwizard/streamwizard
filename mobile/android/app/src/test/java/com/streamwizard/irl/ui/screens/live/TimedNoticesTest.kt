package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.stream.PowerWarning
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-377: timed notices fade at 4 s, stay-until-fixed ones stay while their state lasts (fake clock). */
class TimedNoticesTest {
    private val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    private val wifi = link.copy(linkId = 1, kind = LinkKind.WIFI, alive = true)
    private val cell = link.copy(linkId = 2, kind = LinkKind.CELLULAR, alive = true)
    private val cellLost = cell.copy(alive = false)
    private val wifiLost = wifi.copy(alive = false)

    private fun live(vararg links: SenderLinkStats, recovery: RecoveryState = RecoveryState.NONE) =
        StreamState(phase = StreamPhase.STREAMING, links = links.toList(), recovery = recovery)

    @Test
    fun `all lost stays until back, then Back online fades at 4 s`() {
        val notices = TimedNotices()
        assertNull(notices.update(live(wifi, cell), 0))
        val lost = live(wifiLost, cellLost)
        for (t in listOf(1_000L, 10_000L, 120_000L)) {
            assertNull(notices.update(lost, t))
            assertEquals("All connections lost", troubleBanner(lost)?.title)
        }
        assertEquals(BACK_ONLINE_NOTICE, notices.update(live(wifi, cell), 130_000))
        assertNull("the state notice cleared with its state", troubleBanner(live(wifi, cell)))
        assertEquals(BACK_ONLINE_NOTICE, notices.update(live(wifi, cell), 133_999))
        assertNull(notices.update(live(wifi, cell), 134_000))
    }

    @Test
    fun `a session recovery that ends says Back online`() {
        val notices = TimedNotices()
        notices.update(live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK), 0)
        notices.update(live(wifi, recovery = RecoveryState.NEW_SESSION), 5_000)
        assertEquals(BACK_ONLINE_NOTICE, notices.update(live(wifi), 9_000))
    }

    @Test
    fun `a lost link that answers again says so for 4 s`() {
        val notices = TimedNotices()
        notices.update(live(wifi, cellLost), 0)
        val back = notices.update(live(wifi, cell), 20_000)
        assertEquals("Cellular connection back", back?.title)
        assertEquals("Streaming on Wi-Fi and Cellular.", back?.body)
        assertEquals(NoticeTone.INFO, back?.tone)
        assertEquals(back, notices.update(live(wifi, cell), 23_000))
        assertNull(notices.update(live(wifi, cell), 24_000))
    }

    @Test
    fun `links coming up at the start are no notice`() {
        val notices = TimedNotices()
        val starting = cell.copy(alive = false, lastRxAgeUs = Long.MAX_VALUE)
        assertNull(notices.update(live(wifi, starting), 0))
        assertNull(notices.update(live(wifi, cell), 1_000))
    }

    @Test
    fun `a newer timed notice replaces the older one and gets its own 4 s`() {
        val notices = TimedNotices()
        notices.update(live(wifiLost, cellLost), 0)
        notices.update(live(wifi, cellLost), 1_000) // Back online
        assertEquals("Cellular connection back", notices.update(live(wifi, cell), 3_000)?.title)
        assertEquals("Cellular connection back", notices.update(live(wifi, cell), 6_500)?.title)
        assertNull(notices.update(live(wifi, cell), 7_000))
    }

    @Test
    fun `stopping the stream clears the notice and what was lost`() {
        val notices = TimedNotices()
        notices.update(live(wifiLost, cellLost), 0)
        notices.update(live(wifi), 1_000)
        assertNull(notices.update(StreamState(phase = StreamPhase.IDLE), 2_000))
        assertNull("a new stream does not remember the old drop", notices.update(live(wifi), 3_000))
    }

    @Test
    fun `a new loss ends the good news, a link still down does not`() {
        val notices = TimedNotices()
        notices.update(live(wifiLost, cellLost), 0)
        assertEquals("cellular still down", BACK_ONLINE_NOTICE, notices.update(live(wifi, cellLost), 1_000))
        assertEquals(BACK_ONLINE_NOTICE, notices.update(live(wifi, cellLost), 2_000))
        assertNull("all lost again", notices.update(live(wifiLost, cellLost), 3_000))

        val flap = TimedNotices()
        flap.update(live(wifi, cellLost), 0)
        assertEquals("Cellular connection back", flap.update(live(wifi, cell), 1_000)?.title)
        assertNull("lost again", flap.update(live(wifi, cellLost), 2_000))
    }

    @Test
    fun `another link of the same kind is not back`() {
        val notices = TimedNotices()
        val sim1 = cell.copy(linkId = 2)
        val sim2Lost = cell.copy(linkId = 3, alive = false)
        notices.update(live(wifi, sim1, sim2Lost), 0)
        assertNull(notices.update(live(wifi, sim1), 1_000))
    }

    @Test
    fun `the haptic buzzes once for a new notice, not for a flap or an escalating drop`() {
        val buzz = NoticeBuzz()
        assertEquals(true, buzz.shouldBuzz("Wi-Fi connection lost", 0))
        assertFalse(buzz.shouldBuzz(null, 1_000))
        assertFalse("flap", buzz.shouldBuzz("Wi-Fi connection lost", 2_000))
        assertFalse("escalates within 30 s", buzz.shouldBuzz("All connections lost", 5_000))
        assertEquals(true, buzz.shouldBuzz("Waiting for network", 30_000))
    }

    @Test
    fun `every stay-until-fixed banner has its tone and is not timed`() {
        val tones = mapOf(
            troubleBanner(live(wifi, recovery = RecoveryState.LOGIN_EXPIRED)) to NoticeTone.ERROR,
            troubleBanner(live(wifi, recovery = RecoveryState.LIVE_ELSEWHERE)) to NoticeTone.WARN,
            troubleBanner(live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK)) to NoticeTone.ERROR,
            troubleBanner(live(wifi, recovery = RecoveryState.NEW_SESSION)) to NoticeTone.ERROR,
            troubleBanner(live(wifi).copy(powerWarning = PowerWarning("Phone is too hot", "b", urgent = true))) to NoticeTone.ERROR,
            troubleBanner(live(wifiLost, cellLost)) to NoticeTone.ERROR,
            troubleBanner(live(wifi, cellLost)) to NoticeTone.WARN,
            troubleBanner(live(wifi).copy(powerWarning = PowerWarning("Battery low", "b"))) to NoticeTone.WARN,
            troubleBanner(live(wifi).copy(vpnBlocksBonding = true)) to NoticeTone.WARN,
            troubleBanner(live(wifi), micNotice = "Headset not connected") to NoticeTone.WARN,
        )
        assertEquals(10, tones.size)
        for ((banner, tone) in tones) {
            assertEquals(banner?.title, tone, banner?.tone)
            assertFalse(banner!!.timed)
        }
    }
}
