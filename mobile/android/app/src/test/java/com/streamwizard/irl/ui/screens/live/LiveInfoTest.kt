package com.streamwizard.irl.ui.screens.live

import android.os.PowerManager
import com.streamwizard.irl.media.FrameStats
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamSessionInfo
import com.streamwizard.irl.stream.StreamState
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveInfoTest {
    private val connected = SenderStats.from(LongArray(SenderStats.LEN))!!.copy(state = UplinkState.CONNECTED)
    private val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    private val wifi = link.copy(kind = LinkKind.WIFI, alive = true)
    private val cell = link.copy(kind = LinkKind.CELLULAR, alive = true)
    private val live = StreamState(phase = StreamPhase.STREAMING, senderStats = connected, links = listOf(wifi, cell))

    private fun pipeline(fps: Double) = PipelineSnapshot(
        running = true, error = null, camera = null, encoder = null, targetBitrateBps = null,
        stats = FrameStats.Snapshot(0, 0, 0, 0, fps, 0, null, null),
        captureToOutputUs = null, sensorLeadUs = null, timestampsMatched = 0, timestampsChecked = 0, ptsClock = null,
        malformedBuffers = 0, nonIncreasingTimestamps = 0, keyframesWithoutConfig = 0, recordingDir = null,
        recordingFrames = 0, recordingAudioFrames = 0, recordingAvStartOffsetUs = null, recordingError = null,
        encoders = emptyList(), audio = null, audioOffReason = null, avHeadOffsetUs = null, audioConfigsRepeated = 0,
    )

    @Test
    fun `the auto-grow line shows only while streaming on a session with a max`() {
        val session = StreamSessionInfo("9f3c2a71e04b5d18", emptyList(), Instant.EPOCH, latencyMs = 2_000)
        assertNull("off", autoGrowDelayText(live.copy(session = session)))
        assertNull("no session", autoGrowDelayText(live))
        val on = session.copy(latencyMaxMs = 10_000)
        assertEquals("Delay 2 s · can grow to 10 s", autoGrowDelayText(live.copy(session = on)))
        assertNull("not live yet", autoGrowDelayText(live.copy(session = on, phase = StreamPhase.READY)))
    }

    @Test
    fun `the auto-grow line and the reset follow the ingest's delay`() {
        val on = StreamSessionInfo("9f3c2a71e04b5d18", emptyList(), Instant.EPOCH, latencyMs = 2_000, latencyMaxMs = 10_000)
        fun at(ms: Long) = live.copy(session = on, senderStats = connected.copy(ingestLatencyMs = ms))
        // 0: the ingest sent none yet (or has no SWIRL-391): the start delay, no reset.
        assertEquals("Delay 2 s · can grow to 10 s", autoGrowDelayText(at(0)))
        assertFalse(canResetDelay(at(0)))
        assertFalse("at the start delay", canResetDelay(at(2_000)))
        assertEquals("Delay 7.5 s · can grow to 10 s", autoGrowDelayText(at(7_500)))
        assertTrue(canResetDelay(at(7_500)))
        assertFalse("auto-grow off", canResetDelay(at(7_500).copy(session = on.copy(latencyMaxMs = null))))
    }

    @Test
    fun `info line has fps, ping and lost frames, a dash while unknown`() {
        assertEquals("30 fps · 42 ms · 0 lost", streamInfoText(StreamInfo(29.97, 42, 0)))
        assertEquals("– fps · – ms · 1${THIN_SPACE}234 lost", streamInfoText(StreamInfo(null, null, 1_234)))
    }

    @Test
    fun `info values come from the encoder and the sender`() {
        assertEquals(StreamInfo(null, null, null), streamInfo(StreamState()))
        val stats = connected.copy(
            srttUs = 42_700, framesDroppedQueueFull = 1, framesDroppedNotConnected = 2, framesDroppedGated = 3,
            framesDroppedPacer = 4, framesRejected = 5,
        )
        assertEquals(StreamInfo(29.5, 42, 15), streamInfo(live.copy(senderStats = stats, pipeline = pipeline(29.5))))
        // SWIRL-348: drops before the first keyframe (no stream yet) are not lost frames.
        assertEquals(10L, streamInfo(live.copy(senderStats = stats.copy(framesDroppedStartup = 5))).lostFrames)
        // Counters read one by one: never below 0.
        assertEquals(0L, streamInfo(live.copy(senderStats = stats.copy(framesDroppedStartup = 16))).lostFrames)
        // After a session switch the new sender's start-up drops are a gap the viewer saw.
        assertEquals(15L, streamInfo(live.copy(senderStats = stats.copy(framesDroppedStartup = 5), senderSwitched = true)).lostFrames)
        // No round trip measured yet: unknown, not 0 ms.
        assertNull(streamInfo(live).rttMs)
        // Losses of the senders before a session switch stay counted, also while the new one has not reported.
        assertEquals(25L, streamInfo(live.copy(senderStats = stats, framesLostBefore = 10)).lostFrames)
        assertEquals(10L, streamInfo(live.copy(senderStats = null, framesLostBefore = 10)).lostFrames)
    }

    @Test
    fun `reconnecting while recovery runs, the sender is not connected, or no link is alive`() {
        assertFalse(reconnecting(live))
        assertFalse("one link down, the other carries", reconnecting(live.copy(links = listOf(wifi, cell.copy(alive = false)))))
        assertFalse("no link numbers yet", reconnecting(live.copy(links = emptyList())))
        assertFalse("first connect after going live", reconnecting(live.copy(senderStats = connected.copy(state = UplinkState.CONNECTING))))
        val answeredOnce = connected.copy(state = UplinkState.CONNECTING, handshakeUs = 80_000)
        assertTrue("connecting again after an answer", reconnecting(live.copy(senderStats = answeredOnce)))
        assertTrue(reconnecting(live.copy(links = listOf(wifi.copy(alive = false), cell.copy(alive = false)))))
        assertTrue(reconnecting(live.copy(senderStats = connected.copy(state = UplinkState.DISCONNECTED))))
        assertTrue(reconnecting(live.copy(recovery = RecoveryState.WAITING_FOR_NETWORK)))
        assertTrue(reconnecting(live.copy(recovery = RecoveryState.NEW_SESSION)))
    }

    @Test
    fun `a link whose network is lost counts as dead before the sender notices`() {
        val one = live.copy(links = listOf(wifi.copy(linkId = 0)))
        assertTrue("alive but its network is gone", reconnecting(one.copy(linkNetworks = emptySet())))
        assertTrue("only another link's network is there", reconnecting(one.copy(linkNetworks = setOf(1))))
        assertFalse("alive with its network", reconnecting(one.copy(linkNetworks = setOf(0))))
        assertFalse("no network check without a link manager", reconnecting(one.copy(linkNetworks = null)))
        val two = live.copy(links = listOf(wifi.copy(linkId = 0), cell.copy(linkId = 1)), linkNetworks = setOf(1))
        assertFalse("Wi-Fi lost, cellular carries", reconnecting(two))
        val starting = live.copy(senderStats = connected.copy(state = UplinkState.CONNECTING, handshakeUs = 0))
        assertFalse("first connect, no link numbers yet", reconnecting(starting.copy(links = emptyList(), linkNetworks = setOf(0))))
        assertFalse("first connect, networks not there yet", reconnecting(starting.copy(links = emptyList(), linkNetworks = emptySet())))
    }

    @Test
    fun `heat word follows the chip's heat, none below critical`() {
        assertNull(heatWord(PowerManager.THERMAL_STATUS_NONE))
        assertNull(heatWord(PowerManager.THERMAL_STATUS_LIGHT))
        // SWIRL-350: no word below CRITICAL.
        assertNull(heatWord(PowerManager.THERMAL_STATUS_MODERATE))
        assertNull(heatWord(PowerManager.THERMAL_STATUS_SEVERE))
        assertEquals("too hot", heatWord(PowerManager.THERMAL_STATUS_CRITICAL))
        assertEquals("too hot", heatWord(PowerManager.THERMAL_STATUS_SHUTDOWN))
    }
}
