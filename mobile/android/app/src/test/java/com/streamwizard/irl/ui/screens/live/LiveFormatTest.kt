package com.streamwizard.irl.ui.screens.live

import android.os.PowerManager
import com.streamwizard.irl.net.LimitState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.stream.MediaHealth
import com.streamwizard.irl.stream.PartHealth
import com.streamwizard.irl.stream.PowerWarning
import com.streamwizard.irl.stream.RecordingProblem
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class LiveFormatTest {
    private val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    private val wifi = link.copy(kind = LinkKind.WIFI, alive = true, deliveredKbps = 2_100)
    private val cell = link.copy(kind = LinkKind.CELLULAR, alive = true, deliveredKbps = 2_700)
    private val stats = SenderStats.from(LongArray(SenderStats.LEN))!!.copy(bitrateKbps = 4_820)

    private fun live(vararg links: SenderLinkStats, recovery: RecoveryState = RecoveryState.NONE) =
        StreamState(phase = StreamPhase.STREAMING, senderStats = stats, links = links.toList(), recovery = recovery)

    @Test
    fun `duration is m ss under an hour and h mm ss above`() {
        assertEquals("0:00", liveDurationText(0))
        assertEquals("4:07", liveDurationText(247_900_000))
        assertEquals("1:24:07", liveDurationText(5_047_000_000))
        assertEquals("0:00", liveDurationText(-5))
    }

    @Test
    fun `kbit per second has thin space thousands`() {
        assertEquals("4${THIN_SPACE}820 kbit/s", kbpsText(4_820))
        assertEquals("900 kbit/s", kbpsText(900))
        assertEquals("12${THIN_SPACE}000 kbit/s", kbpsText(12_000))
    }

    @Test
    fun `Mbit per second has one decimal`() {
        assertEquals("2.1 Mbit/s", mbpsText(2_100))
        assertEquals("0.0 Mbit/s", mbpsText(0))
    }

    @Test
    fun `down text`() {
        assertEquals("Down 0:14", downText(14_000_000))
        assertEquals("Down", downText(Long.MAX_VALUE))
        assertEquals("Down", downText(null))
    }

    @Test
    fun `chip colour - plain below critical, red from critical`() {
        // SWIRL-350: the phone's own status up to SEVERE, even with a hot battery, stays plain.
        val cool = listOf(PowerManager.THERMAL_STATUS_NONE, PowerManager.THERMAL_STATUS_LIGHT, PowerManager.THERMAL_STATUS_MODERATE, PowerManager.THERMAL_STATUS_SEVERE)
        for (status in cool) {
            val chip = PhoneHealth(80, 48.0, status)
            assertNull(heatStatus(chip.heat))
            assertNull(heatWord(chip.heat))
        }
        val own = PhoneHealth(80, 38.0, PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals(Status.Bad, heatStatus(own.heat))
        assertEquals("too hot", heatWord(own.heat))
        val critical = PhoneHealth(80, 38.0).withPowerHeat(PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals(Status.Bad, heatStatus(critical.heat))
        assertEquals("too hot", heatWord(critical.heat))
        assertEquals("38 °C", temperatureText(38.0, heat = null))
        assertEquals("44 °C hot", temperatureText(44.0, heat = "hot"))
        assertEquals("100 °F", temperatureText(38.0, heat = null, fahrenheit = true))
        assertEquals("111 °F hot", temperatureText(44.0, heat = "hot", fahrenheit = true))
    }

    @Test
    fun `bitrate line counts live links, lowered when capped`() {
        assertEquals(BitrateLine("4${THIN_SPACE}820 kbit/s · 2 links", false), bitrateLine(live(wifi, cell)))
        assertEquals(BitrateLine("4${THIN_SPACE}820 kbit/s · 1 link", false), bitrateLine(live(wifi, cell.copy(alive = false))))
        assertEquals(
            BitrateLine("4${THIN_SPACE}820 kbit/s · lowered", true),
            bitrateLine(live(wifi.copy(limitState = LimitState.CAPPED), cell.copy(alive = false))),
        )
        assertNull(bitrateLine(StreamState()))
    }

    @Test
    fun `bitrate line shows the encoder's rate under a power cap, not the sender's`() {
        val sender6000 = live(wifi).copy(senderStats = stats.copy(bitrateKbps = 6_000))
        assertEquals("6${THIN_SPACE}000 kbit/s · 1 link", bitrateLine(sender6000)?.text)
        assertEquals("4${THIN_SPACE}000 kbit/s · 1 link", bitrateLine(sender6000.copy(powerCapKbps = 4_000))?.text)
        assertEquals("a cap above the rate changes nothing", "4${THIN_SPACE}820 kbit/s · 1 link", bitrateLine(live(wifi).copy(powerCapKbps = 5_000))?.text)
    }

    @Test
    fun `trouble banner for a lost link or recovery, only while live`() {
        assertNull(troubleBanner(live(wifi, cell)))
        assertEquals(
            TroubleBanner("Cellular connection lost", "Streaming on Wi-Fi only."),
            troubleBanner(live(wifi, cell.copy(alive = false))),
        )
        assertEquals("Waiting for network", troubleBanner(live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK))?.title)
        assertNull(troubleBanner(StreamState(links = listOf(cell.copy(alive = false)))))
        assertNull("only while streaming", troubleBanner(live(wifi, cell.copy(alive = false)).copy(phase = StreamPhase.STARTING)))
        assertNull("never answered: still coming up", troubleBanner(live(wifi, cell.copy(alive = false, lastRxAgeUs = Long.MAX_VALUE))))
    }

    @Test
    fun `VPN note while streaming, a lost link or recovery wins over it`() {
        val vpn = live(wifi).copy(vpnBlocksBonding = true)
        assertEquals(
            TroubleBanner(
                "VPN blocks bonding",
                "All links go through the VPN, so no bonding. Exclude StreamWizard in your VPN app (split tunnelling), or turn the VPN off.",
            ),
            troubleBanner(vpn),
        )
        assertEquals("Cellular connection lost", troubleBanner(live(wifi, cell.copy(alive = false)).copy(vpnBlocksBonding = true))?.title)
        assertEquals("Waiting for network", troubleBanner(live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK).copy(vpnBlocksBonding = true))?.title)
        assertNull("only while streaming", troubleBanner(vpn.copy(phase = StreamPhase.STARTING)))
    }

    @Test
    fun `mic choice notice while live, gone once the chosen mic connects, every other trouble wins`() {
        val notice = "Wired/USB mic not connected, using phone mic"
        assertEquals(TroubleBanner("Microphone", notice), troubleBanner(live(wifi, cell), notice))
        assertNull("the chosen mic connected", troubleBanner(live(wifi, cell), micNotice = null))
        assertNull("only while streaming", troubleBanner(live(wifi).copy(phase = StreamPhase.STARTING), notice))
        assertEquals("VPN blocks bonding", troubleBanner(live(wifi).copy(vpnBlocksBonding = true), notice)?.title)
        assertEquals("Cellular connection lost", troubleBanner(live(wifi, cell.copy(alive = false)), notice)?.title)
    }

    @Test
    fun `power warning after a lost link, before the VPN note`() {
        val hot = live(wifi).copy(powerWarning = PowerWarning("Battery low", "15 % left. Plug in a charger."), vpnBlocksBonding = true)
        assertEquals(TroubleBanner("Battery low", "15 % left. Plug in a charger."), troubleBanner(hot))
        assertEquals("Cellular connection lost", troubleBanner(live(wifi, cell.copy(alive = false)).copy(powerWarning = hot.powerWarning))?.title)
    }

    @Test
    fun `an urgent power warning outranks a lost link, not recovery`() {
        val empty = PowerWarning("Battery very low", "4 % left. The stream stops at 2 %.", urgent = true)
        assertEquals("Battery very low", troubleBanner(live(wifi, cell.copy(alive = false)).copy(powerWarning = empty))?.title)
        assertEquals("Waiting for network", troubleBanner(live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK).copy(powerWarning = empty))?.title)
    }

    @Test
    fun `login expired asks to sign in with a button, never the raw error`() {
        val expired = live(wifi, recovery = RecoveryState.LOGIN_EXPIRED).copy(recoveryMessage = "HTTP 401: JWT expired at 12:00")
        val banner = troubleBanner(expired)!!
        assertEquals("Sign in again to keep streaming", banner.title)
        assertEquals(BannerAction.SIGN_IN, banner.action)
        assertEquals("Sign in", banner.action?.label)
        assertFalse("raw error shown: ${banner.body}", banner.body.contains("401") || banner.body.contains("JWT"))
        assertEquals("it outranks an urgent power warning too", banner, troubleBanner(expired.copy(powerWarning = PowerWarning("Battery very low", "x", urgent = true))))
    }

    @Test
    fun `live on another phone has a button to stream here`() {
        val banner = troubleBanner(live(wifi, recovery = RecoveryState.LIVE_ELSEWHERE))!!
        assertEquals("You're live on another phone", banner.title)
        assertEquals("Stream here instead", banner.action?.label)
    }

    @Test
    fun `other recovery says it in plain words, never the raw error, and has no button`() {
        val reconnecting = TroubleBanner("Reconnecting", "Connection to the server dropped. Reconnecting…", tone = NoticeTone.ERROR)
        val switching = live(wifi, recovery = RecoveryState.NEW_SESSION).copy(recoveryMessage = "HTTP 503: upstream connect error")
        assertEquals(reconnecting, troubleBanner(switching))
        assertEquals(reconnecting, troubleBanner(live(wifi, recovery = RecoveryState.NEW_SESSION)))
        val waiting = live(wifi, recovery = RecoveryState.WAITING_FOR_NETWORK).copy(recoveryMessage = "java.net.UnknownHostException")
        assertEquals(TroubleBanner("Waiting for network", "Your phone has no internet. The stream comes back when it does.", tone = NoticeTone.ERROR), troubleBanner(waiting))
        assertNull(troubleBanner(waiting)?.action)
    }

    @Test
    fun `all links down says all connections lost, one down names it`() {
        assertEquals(
            TroubleBanner("All connections lost", "Reconnecting…", tone = NoticeTone.ERROR),
            troubleBanner(live(wifi.copy(alive = false), cell.copy(alive = false))),
        )
        assertEquals(TroubleBanner("All connections lost", "Reconnecting…", tone = NoticeTone.ERROR), troubleBanner(live(cell.copy(alive = false))))
        assertEquals(
            TroubleBanner("Wi-Fi connection lost", "Streaming on Cellular only."),
            troubleBanner(live(wifi.copy(alive = false), cell)),
        )
        assertNull("no action on link banners", troubleBanner(live(wifi, cell.copy(alive = false)))?.action)
    }

    private fun failed(restartable: Boolean = true) =
        PartHealth.Failed("camera 0: ERROR_CAMERA_DEVICE", sinceUs = 0, failedAttempts = 2, restarting = false, restartable = restartable)

    @Test
    fun `no video says so in plain words, only recovery wins over it`() {
        val noVideo = live(wifi, cell).copy(media = MediaHealth(video = failed()))
        assertEquals(NO_VIDEO_BANNER, troubleBanner(noVideo))
        assertEquals(NoticeTone.ERROR, NO_VIDEO_BANNER.tone)
        val empty = PowerWarning("Battery very low", "4 % left. The stream stops at 2 %.", urgent = true)
        assertEquals("No video", troubleBanner(noVideo.copy(powerWarning = empty))?.title)
        assertEquals("No video", troubleBanner(noVideo.copy(links = listOf(wifi, cell.copy(alive = false))))?.title)
        assertEquals("Reconnecting", troubleBanner(noVideo.copy(recovery = RecoveryState.NEW_SESSION))?.title)
        assertNull("only while streaming", troubleBanner(noVideo.copy(phase = StreamPhase.STARTING)))
        assertEquals(NO_ENCODER_BANNER, troubleBanner(noVideo.copy(media = MediaHealth(video = failed(restartable = false)))))
    }

    @Test
    fun `no sound says so, after no video and all links lost, before one lost link`() {
        val noSound = live(wifi, cell).copy(media = MediaHealth(audio = failed()))
        assertEquals(NO_SOUND_BANNER, troubleBanner(noSound))
        assertEquals("No sound", troubleBanner(noSound.copy(links = listOf(wifi, cell.copy(alive = false))))?.title)
        assertEquals("All connections lost", troubleBanner(noSound.copy(links = listOf(cell.copy(alive = false))))?.title)
        assertEquals("No video", troubleBanner(noSound.copy(media = MediaHealth(video = failed(), audio = failed())))?.title)
        val taken = noSound.copy(media = MediaHealth(audio = PartHealth.Taken("mic in use by a call")))
        assertEquals(
            TroubleBanner("No sound", "Mic in use by a call. Viewers hear you again once it's free.", tone = NoticeTone.ERROR),
            troubleBanner(taken),
        )
        assertNull("no mic in this stream", troubleBanner(noSound.copy(media = MediaHealth(audio = PartHealth.Off))))
    }

    @Test
    fun `a phone recording problem shows while nothing else is wrong`() {
        val problem = RecordingProblem("Phone recording stopped", "The storage was too slow. The stream goes on.")
        val stopped = TroubleBanner(problem.title, problem.body)
        assertEquals(stopped, troubleBanner(live(wifi, cell), recording = problem))
        assertEquals(NoticeTone.WARN, stopped.tone)
        assertEquals("Microphone", troubleBanner(live(wifi, cell), "Phone mic in use", problem)?.title)
        assertEquals("No video", troubleBanner(live(wifi, cell).copy(media = MediaHealth(video = failed())), recording = problem)?.title)
        assertNull("only while streaming", troubleBanner(StreamState(), recording = problem))
    }
}
