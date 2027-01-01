package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.RefreshFailureKind
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import java.time.Instant
import org.junit.Test

class StreamNotificationFormatTest {

    @Test
    fun `elapsed time is m_ss under an hour and h_mm_ss after`() {
        assertEquals("0:00", formatElapsed(0))
        assertEquals("0:00", formatElapsed(-5_000_000))
        assertEquals("0:59", formatElapsed(59_999_999))
        assertEquals("12:34", formatElapsed(754_000_000))
        assertEquals("59:59", formatElapsed(3_599_000_000))
        assertEquals("1:00:00", formatElapsed(3_600_000_000))
        assertEquals("1:02:03", formatElapsed(3_723_500_000))
        assertEquals("25:00:00", formatElapsed(90_000_000_000))
    }

    @Test
    fun `streaming shows the sender state and the elapsed time`() {
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
        )
        assertEquals("connected · 12:34", streamNotificationText(st))
        assertEquals(
            "disconnected · 12:34",
            streamNotificationText(st.copy(uplink = ProtocolUplink.Status(state = UplinkState.DISCONNECTED))),
        )
    }

    @Test
    fun `streaming adds the bitrate and the links once the sender reports`() {
        val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
            senderStats = SenderStats.from(LongArray(SenderStats.LEN))!!.copy(bitrateKbps = 4_820),
            links = listOf(link.copy(kind = LinkKind.WIFI, alive = true), link.copy(kind = LinkKind.CELLULAR, alive = true)),
        )
        assertEquals("connected · 12:34 · 4\u202F820 kbit/s · 2 links", streamNotificationText(st))
        assertEquals("connected · 12:34 · 4\u202F820 kbit/s · 1 link", streamNotificationText(st.copy(links = st.links.take(1))))
        // SWIRL-346: a power cap (none from heat since SWIRL-350) holds the encoder under the sender's 6 000: the cap is what goes out.
        val capped = st.copy(senderStats = st.senderStats!!.copy(bitrateKbps = 6_000), powerCapKbps = 4_000)
        assertEquals("connected · 12:34 · 4\u202F000 kbit/s · 2 links", streamNotificationText(capped))
        // A bitrate step or a link change waits for the next interval: no post at once.
        assertEquals(
            streamNotificationKey(st),
            streamNotificationKey(st.copy(senderStats = st.senderStats!!.copy(bitrateKbps = 3_000), links = emptyList())),
        )
    }

    @Test
    fun `session recovery replaces the sender state and is never shown as connected`() {
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
        )
        assertEquals("reconnecting: new session · 12:34", streamNotificationText(st.copy(recovery = RecoveryState.NEW_SESSION)))
        assertEquals("waiting for network · 12:34", streamNotificationText(st.copy(recovery = RecoveryState.WAITING_FOR_NETWORK)))
        assertEquals("reconnect paused: login expired · 12:34", streamNotificationText(st.copy(recovery = RecoveryState.LOGIN_EXPIRED)))
        assertEquals("live on another phone · 12:34", streamNotificationText(st.copy(recovery = RecoveryState.LIVE_ELSEWHERE)))
        for (r in RecoveryState.entries.filter { it != RecoveryState.NONE }) {
            assertFalse(streamNotificationText(st.copy(recovery = r)).contains("connected"))
            assertTrue("posted at once", streamNotificationKey(st) != streamNotificationKey(st.copy(recovery = r)))
        }
    }

    @Test
    fun `the muted state is in the text and the button flips between Mute and Unmute`() {
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
        )
        assertEquals(NotificationMuteAction.MUTE, notificationMuteAction(st))
        assertEquals("connected · mic muted · 12:34", streamNotificationText(st.copy(micMuted = true)))
        assertEquals(NotificationMuteAction.UNMUTE, notificationMuteAction(st.copy(micMuted = true)))
        assertEquals("waiting for network · mic muted · 12:34", streamNotificationText(st.copy(micMuted = true, recovery = RecoveryState.WAITING_FOR_NETWORK)))
        assertEquals("starting · mic muted", streamNotificationText(StreamState(phase = StreamPhase.STARTING, micMuted = true)))
        assertEquals(NotificationMuteAction.UNMUTE, notificationMuteAction(StreamState(phase = StreamPhase.STARTING, micMuted = true)))
        assertNull("not live: no button", notificationMuteAction(StreamState(phase = StreamPhase.STOPPING, micMuted = true)))
        assertNull(notificationMuteAction(StreamState(micMuted = true)))
        assertEquals("stopping", streamNotificationText(StreamState(phase = StreamPhase.STOPPING, micMuted = true)))
        assertTrue("posted at once", streamNotificationKey(st) != streamNotificationKey(st.copy(micMuted = true)))
    }

    @Test
    fun `the mic choice notice follows the mute and is posted at once`() {
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
        )
        val notice = "Bluetooth mic disconnected, using phone mic"
        assertEquals("connected · $notice · 12:34", streamNotificationText(st, notice))
        assertEquals("connected · mic muted · $notice · 12:34", streamNotificationText(st.copy(micMuted = true), notice))
        assertEquals("starting · $notice", streamNotificationText(StreamState(phase = StreamPhase.STARTING), notice))
        assertTrue("posted at once", streamNotificationKey(st) != streamNotificationKey(st, micNotice = notice))
        assertFalse(streamStatusIsProblem(st))
        assertTrue("the line turns red", streamStatusIsProblem(st, notice))
    }

    @Test
    fun `one status line - video failure, then recovery, then the sender, then audio and mute`() {
        val st = StreamState(
            phase = StreamPhase.STREAMING,
            uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            streamingSinceUs = 1_000_000,
            nowUs = 755_000_000,
        )
        val frozen = PartHealth.Failed("camera disconnected (in use by another app?)", 0, failedAttempts = 0, restarting = true)
        val micFailed = PartHealth.Failed("the microphone stopped sending audio", 0, failedAttempts = 2, restarting = false)
        assertEquals(
            "no video: camera disconnected (in use by another app?), restarting · 12:34",
            streamNotificationText(st.copy(media = MediaHealth(video = frozen))),
        )
        assertEquals(
            "the video failure outranks session recovery",
            "no video: camera disconnected (in use by another app?), restarting · 12:34",
            streamNotificationText(st.copy(media = MediaHealth(video = frozen), recovery = RecoveryState.NEW_SESSION)),
        )
        assertEquals(
            "connected · no audio: the microphone stopped sending audio; restart failed (2×), retrying · mic muted · 12:34",
            streamNotificationText(st.copy(media = MediaHealth(audio = micFailed), micMuted = true)),
        )
        assertEquals("connected · mic in use by a call · 12:34", streamNotificationText(st.copy(media = MediaHealth(audio = PartHealth.Taken("mic in use by a call")))))
        assertEquals("connected · 12:34", streamNotificationText(st.copy(media = MediaHealth(audio = PartHealth.Off))))
        assertFalse(streamStatusIsProblem(st))
        assertTrue(streamStatusIsProblem(st.copy(media = MediaHealth(video = frozen))))
        assertTrue(streamStatusIsProblem(st.copy(media = MediaHealth(audio = micFailed))))
        assertTrue(streamStatusIsProblem(st.copy(recovery = RecoveryState.WAITING_FOR_NETWORK)))
        assertTrue(streamStatusIsProblem(st.copy(uplink = ProtocolUplink.Status(state = UplinkState.DISCONNECTED))))
        for (h in listOf(MediaHealth(video = frozen), MediaHealth(audio = micFailed), MediaHealth(audio = PartHealth.Taken("x")))) {
            assertTrue("posted at once", streamNotificationKey(st) != streamNotificationKey(st.copy(media = h)))
        }
        assertEquals(
            "a new attempt count reposts",
            false,
            streamNotificationKey(st.copy(media = MediaHealth(audio = micFailed))) == streamNotificationKey(st.copy(media = MediaHealth(audio = micFailed.copy(failedAttempts = 3)))),
        )
        val noEncoder = PartHealth.Failed("No hardware video encoder", 0, 0, restarting = false, restartable = false)
        assertEquals("no video: No hardware video encoder · 12:34", streamNotificationText(st.copy(media = MediaHealth(video = noEncoder))))
    }

    @Test
    fun `other phases say what the stream is doing`() {
        assertEquals("starting", streamNotificationText(StreamState(phase = StreamPhase.STARTING)))
        assertEquals("stopping", streamNotificationText(StreamState(phase = StreamPhase.STOPPING)))
        assertEquals("ending the session", streamNotificationText(StreamState(endingSessions = 1)))
        assertEquals("stopped", streamNotificationText(StreamState()))
        assertEquals("starting · 0:00", streamNotificationText(StreamState(phase = StreamPhase.STREAMING)))
    }

    @Test
    fun `the throttle posts on a change at once and otherwise every interval`() {
        val t = NotificationThrottle(intervalMs = 5_000)
        val connected = StreamPhase.STREAMING to UplinkState.CONNECTED
        assertTrue(t.shouldPost(connected, nowMs = 1_000))
        assertFalse(t.shouldPost(connected, nowMs = 1_500))
        assertFalse(t.shouldPost(connected, nowMs = 5_999))
        assertTrue(t.shouldPost(connected, nowMs = 6_000))
        assertTrue("state change", t.shouldPost(StreamPhase.STREAMING to UplinkState.DISCONNECTED, nowMs = 6_100))
        assertFalse(t.shouldPost(StreamPhase.STREAMING to UplinkState.DISCONNECTED, nowMs = 6_200))
    }

    @Test
    fun `the key changes with phase and sender state only`() {
        val a = StreamState(phase = StreamPhase.STREAMING, uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED), nowUs = 1)
        assertEquals(streamNotificationKey(a), streamNotificationKey(a.copy(nowUs = 9_000_000)))
        assertTrue(streamNotificationKey(a) != streamNotificationKey(a.copy(phase = StreamPhase.STOPPING)))
    }

    @Test
    fun `the title says what the stream is doing`() {
        assertEquals("Starting your stream…", streamNotificationTitle(StreamState(phase = StreamPhase.STARTING)))
        assertEquals("You're live", streamNotificationTitle(StreamState(phase = StreamPhase.STREAMING)))
        assertEquals("Stopping your stream…", streamNotificationTitle(StreamState(phase = StreamPhase.STOPPING)))
        assertEquals("Stream ended", streamNotificationTitle(StreamState(phase = StreamPhase.READY)))
        val ending = StreamState(phase = StreamPhase.READY, endingSessions = 1)
        assertEquals("Ending your stream…", streamNotificationTitle(ending))
        assertTrue("the title change reposts at once", streamNotificationKey(ending) != streamNotificationKey(ending.copy(endingSessions = 0)))
    }

    @Test
    fun `the account line shows only when the token is not fine`() {
        val t = Instant.parse("2026-11-21T12:00:00Z")
        assertNull(accountNotificationLine(TokenHealth.Initializing))
        assertNull(accountNotificationLine(TokenHealth.Ok(t)))
        assertEquals(
            "Account: can't renew your sign-in, still trying",
            accountNotificationLine(TokenHealth.Retrying(t, RefreshFailureKind.NETWORK, t.plusSeconds(600))),
        )
        assertEquals(
            "Account: sign-in expired, still trying",
            accountNotificationLine(TokenHealth.Expired(t, RefreshFailureKind.SERVER, t)),
        )
        assertEquals("Account: signed out, the stream can't end cleanly", accountNotificationLine(TokenHealth.SignedOut))
    }

    @Test
    fun `the key changes with the account line, not with the token expiry`() {
        val t = Instant.parse("2026-11-21T12:00:00Z")
        val st = StreamState(phase = StreamPhase.STREAMING, uplink = ProtocolUplink.Status(state = UplinkState.CONNECTED))
        assertEquals(streamNotificationKey(st, TokenHealth.Ok(t)), streamNotificationKey(st, TokenHealth.Ok(t.plusSeconds(3_600))))
        val failing = TokenHealth.Retrying(t, RefreshFailureKind.NETWORK, t.plusSeconds(600))
        assertTrue(streamNotificationKey(st, TokenHealth.Ok(t)) != streamNotificationKey(st, failing))
        assertEquals(
            "cause changes do not repost at once",
            streamNotificationKey(st, failing),
            streamNotificationKey(st, failing.copy(cause = RefreshFailureKind.SERVER)),
        )
        assertTrue(streamNotificationKey(st, failing) != streamNotificationKey(st, TokenHealth.SignedOut))
    }

    @Test
    fun `the foreground is needed while live, stopping or ending a session`() {
        assertFalse(StreamState().needsForeground)
        assertFalse(StreamState(phase = StreamPhase.READY).needsForeground)
        assertTrue(StreamState(phase = StreamPhase.STARTING).needsForeground)
        assertTrue(StreamState(phase = StreamPhase.STREAMING).needsForeground)
        assertTrue(StreamState(phase = StreamPhase.STOPPING).needsForeground)
        assertTrue(StreamState(endingSessions = 1).needsForeground)
    }
}
