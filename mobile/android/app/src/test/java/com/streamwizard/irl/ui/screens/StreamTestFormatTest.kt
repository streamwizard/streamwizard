package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.auth.RefreshFailureKind
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LimitState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.SenderFailReason
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.RenewalState
import com.streamwizard.irl.stream.StreamState
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamTestFormatTest {

    @Test
    fun `the account token line shows the health with times only`() {
        val zone = ZoneOffset.UTC
        val t = Instant.parse("2026-11-21T12:34:56Z")
        assertEquals("Account token: loading", tokenHealthText(TokenHealth.Initializing, zone))
        assertEquals("Account token: OK, valid until 13:34", tokenHealthText(TokenHealth.Ok(t.plusSeconds(3_600)), zone))
        assertEquals(
            "Account token: refresh failing since 12:34:56 (network), retrying",
            tokenHealthText(TokenHealth.Retrying(t, RefreshFailureKind.NETWORK, t.plusSeconds(600)), zone),
        )
        assertEquals(
            "Account token: expired, refresh failing since 12:34:56 (server), retrying",
            tokenHealthText(TokenHealth.Expired(t, RefreshFailureKind.SERVER, null), zone),
        )
        assertEquals("Account token: signed out", tokenHealthText(TokenHealth.SignedOut, zone))
    }

    @Test
    fun `the signed-out banner shows only when signed out`() {
        assertTrue(StreamTestState(tokenHealth = TokenHealth.SignedOut).signedOutBanner)
        assertFalse(StreamTestState(tokenHealth = TokenHealth.Initializing).signedOutBanner)
        assertFalse(StreamTestState(tokenHealth = TokenHealth.Ok(Instant.EPOCH)).signedOutBanner)
    }

    @Test
    fun `ingest override accepts host and port`() {
        assertEquals(IngestEndpoint("10.0.2.2", 7000), parseIngestOverride("10.0.2.2:7000"))
        assertEquals(IngestEndpoint("10.0.2.2", 7000), parseIngestOverride("  10.0.2.2:7000 "))
        assertEquals(IngestEndpoint("ingest.local", 1), parseIngestOverride("ingest.local:1"))
        assertEquals(IngestEndpoint("::1", 65535), parseIngestOverride("[::1]:65535"))
        assertEquals(IngestEndpoint("fe80::1", 7000), parseIngestOverride("[fe80::1]:7000"))
    }

    @Test
    fun `ingest override rejects malformed input`() {
        for (bad in listOf(
            "", "10.0.2.2", "10.0.2.2:", ":7000", "10.0.2.2:0", "10.0.2.2:65536", "10.0.2.2:-1",
            "10.0.2.2:70a", "::1:7000", "[::1:7000", "[]:7000", "a b:7000", "http://x:7000", "x/y:7000",
        )) {
            assertNull(bad, parseIngestOverride(bad))
        }
    }

    @Test
    fun `stats text shows state, rtt, loss and frames per type`() {
        val v = LongArray(SenderStats.LEN)
        v[0] = 1
        v[3] = 1_800 // accepted
        v[4] = 1_790 // sent
        v[16] = 12 // retransmits
        v[25] = 4 // nacks
        v[29] = 6_000
        v[30] = 2_500 // srtt µs
        v[34] = 3 // dropped by the pacer
        v[35] = 4_500 // oldest waiting frame, µs
        v[36] = 18 // packets waiting
        v[37] = 9_000 // pacing kbit/s
        v[38] = 6_000 // bitrate applied
        v[39] = 1 // from the ingest
        val text = streamTestStatsText(
            status = ProtocolUplink.Status(state = UplinkState.CONNECTED, keyframeRequestsForwarded = 2, bitrateTargetKbps = 6_000, latencyMs = 4_000),
            stats = SenderStats.from(v),
            sink = ProtocolSink.Snapshot(
                perType = mapOf(
                    FrameType.KEY to ProtocolSink.TypeCount(30, 30),
                    FrameType.AUDIO to ProtocolSink.TypeCount(2_800, 2_790),
                ),
                lateFrames = 0,
                errors = 0,
            ),
            target = IngestEndpoint("10.0.2.2", 7000),
            streamingForUs = 60_000_000,
        )
        assertTrue(text, text.contains("sending to      10.0.2.2:7000"))
        assertTrue(text, text.contains("state           connected"))
        assertTrue(text, text.contains("latency budget  4000 ms (session)"))
        assertTrue(text, text.contains("streaming for   60 s"))
        assertTrue(text, text.contains("rtt             2.5 ms"))
        assertTrue(text, text.contains("accepted 1800, sent 1790"))
        assertTrue(text, text.contains("retransmits     12"))
        assertTrue(text, text.contains("nacks 4"))
        assertTrue(text, text.contains("bitrate target  6000 kbit/s (ingest)"))
        assertTrue(text, text.contains("gated 0, pacer 3"))
        assertTrue(text, text.contains("pacing          9000 kbit/s, 18 packets waiting, oldest 4.5 ms"))
        assertTrue(text, text.contains("  key           30/30"))
        assertTrue(text, text.contains("  audio         2790/2800"))
        assertTrue(text, !text.contains("errors"))
    }

    @Test
    fun `stats text shows the bitrate target with its source, the max, encoder output and send rate`() {
        fun stats(kbps: Long, source: Long, steps: Long, sendKbps: Long) = SenderStats.from(
            LongArray(SenderStats.LEN).also {
                it[0] = 1
                it[38] = kbps
                it[39] = source
                it[40] = steps
                it[41] = sendKbps
            },
        )!!
        val text = streamTestStatsText(
            status = ProtocolUplink.Status(state = UplinkState.CONNECTED, bitrateMaxKbps = 6_000),
            stats = stats(1_400, 2, 2, 1_350),
            sink = null,
            target = null,
            streamingForUs = null,
            encoderOutBps = 1_420_000,
        )
        assertTrue(text, text.contains("bitrate target  1400 kbit/s (fallback, 2 steps)"))
        assertTrue(text, text.contains("bitrate max     6000 kbit/s"))
        assertTrue(text, text.contains("encoder out     1420 kbit/s"))
        assertTrue(text, text.contains("send rate       1350 kbit/s"))
        assertEquals("2500 kbit/s (none yet, start)", bitrateTargetText(stats(2_500, 0, 0, 0)))
        assertEquals("3000 kbit/s (ingest)", bitrateTargetText(stats(3_000, 1, 1, 0)))
        assertEquals("500 kbit/s (fallback, 1 step)", bitrateTargetText(stats(500, 2, 1, 0)))
        // Before the encoder or the sender runs: no bitrate lines.
        val idle = streamTestStatsText(ProtocolUplink.Status(), null, null, null, null)
        assertFalse(idle, idle.contains("bitrate target"))
        assertFalse(idle, idle.contains("bitrate max"))
        assertFalse(idle, idle.contains("send rate"))
        assertFalse(idle, idle.contains("encoder out"))
    }

    @Test
    fun `stats text shows session recovery instead of the sender state, and the switch count`() {
        fun text(recovery: SessionRecoveryStatus) = streamTestStatsText(
            status = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            stats = null,
            sink = null,
            target = null,
            streamingForUs = null,
            recovery = recovery,
        )
        val switching = text(SessionRecoveryStatus(RecoveryState.NEW_SESSION, switches = 2, failedRequests = 1, lastFailure = "Network or server error"))
        assertTrue(switching, switching.contains("state           reconnecting: new session"))
        assertTrue(switching, !switching.contains("connected\n") && !switching.endsWith("connected"))
        assertTrue(switching, switching.contains("session switch  2 (failed requests 1)"))
        assertTrue(switching, switching.contains("last failure    Network or server error"))
        val waiting = text(SessionRecoveryStatus(RecoveryState.WAITING_FOR_NETWORK, 0, 0, null))
        assertTrue(waiting, waiting.contains("state           waiting for network"))
        assertTrue(switching, !switching.contains("latency budget"))
        val normal = text(SessionRecoveryStatus(RecoveryState.NONE, 1, 0, null))
        assertTrue(normal, normal.contains("state           connected"))
        assertTrue(normal, normal.contains("session switch  1 (failed requests 0)"))
    }

    @Test
    fun `stats text shows the renewal count, state and next time, never instead of the sender state`() {
        fun text(renewal: SessionRenewalStatus?) = streamTestStatsText(
            status = ProtocolUplink.Status(state = UplinkState.CONNECTED),
            stats = null,
            sink = null,
            target = null,
            streamingForUs = null,
            renewal = renewal,
        )
        val scheduled = text(SessionRenewalStatus(RenewalState.SCHEDULED, renewals = 2, failures = 1, nextInUs = (22 * 3_600 + 59 * 60 + 30) * 1_000_000L, lastFailure = "timed out"))
        assertTrue(scheduled, scheduled.contains("state           connected"))
        assertTrue(scheduled, scheduled.contains("renewals        2 (failed 1), scheduled, next in 22 h 59 min"))
        assertTrue(scheduled, scheduled.contains("renew failure   timed out"))
        val inFlight = text(SessionRenewalStatus(RenewalState.IN_FLIGHT, 0, 0, null, null))
        assertTrue(inFlight, inFlight.contains("renewals        0 (failed 0), renewing\n") || inFlight.endsWith("renewals        0 (failed 0), renewing"))
        assertFalse(inFlight, inFlight.contains("renew failure"))
        val waiting = text(SessionRenewalStatus(RenewalState.WAITING, 0, 0, 0, null))
        assertTrue(waiting, waiting.contains("renewals        0 (failed 0), due, waiting for a connected sender"))
        assertFalse(waiting, waiting.contains("next in"))
        assertFalse(text(null).contains("renewals"))
        assertEquals("45 s", shortDurationText(45_900_000))
        assertEquals("12 min 5 s", shortDurationText((12 * 60 + 5) * 1_000_000L))
        assertEquals("0 s", shortDurationText(-1))
    }

    @Test
    fun `renewalStatus counts down from the state's clock`() {
        val state = StreamState(
            renewal = RenewalState.SCHEDULED,
            sessionRenewals = 3,
            sessionRenewFailures = 4,
            nextRenewalAtUs = 90_000_000,
            renewalMessage = "HTTP 503",
            nowUs = 30_000_000,
        )
        assertEquals(SessionRenewalStatus(RenewalState.SCHEDULED, 3, 4, 60_000_000, "HTTP 503"), state.renewalStatus())
        assertEquals(0L, state.copy(nowUs = 100_000_000).renewalStatus().nextInUs)
        assertNull(StreamState().renewalStatus().nextInUs)
    }

    @Test
    fun `stats text names the fail reason and start error`() {
        val text = streamTestStatsText(
            status = ProtocolUplink.Status(state = UplinkState.FAILED, failReason = SenderFailReason.NO_ANSWER, error = "sender did not start: x"),
            stats = null,
            sink = null,
            target = null,
            streamingForUs = null,
        )
        assertTrue(text, text.contains("failed (no answer from the ingest)"))
        assertTrue(text, text.contains("sender did not start: x"))
    }

    @Test
    fun `stats text shows the preview mode and the longest video gap while the camera runs`() {
        fun text(preview: PreviewStatus?) = streamTestStatsText(
            status = null,
            stats = null,
            sink = null,
            target = null,
            streamingForUs = null,
            preview = preview,
        )
        val shown = text(PreviewStatus(mode = "stage", reconfigurations = 0, maxFrameGapUs = 41_700, longFrameGaps = 0))
        assertTrue(shown, shown.contains("preview         stage (rebuilt 0)"))
        assertTrue(shown, shown.contains("video gap       max 42 ms, 0 gaps >= 100 ms"))
        val off = text(PreviewStatus(mode = null, reconfigurations = 0, maxFrameGapUs = 0, longFrameGaps = 0))
        assertTrue(off, !off.contains("preview"))
    }

    @Test
    fun `link status line shows rtt with its variation, flight, delivered rate, loss and video share`() {
        val l = SenderLinkStats(
            linkId = 1, kind = LinkKind.WIFI, alive = true, primary = true, srttUs = 12_340, rttSamples = 9,
            lastRxAgeUs = 0, dataSent = 100, videoSent = 90, retransmits = 0, nacked = 0, lossPermille = 4,
            videoSharePermille = 500, received = 10, ingestRttUs = 0, ingestLossPermyriad = 0, ingestRecvKbps = 0,
            datagramsSent = 0, bytesSent = 0, sendErrors = 0, rebinds = 0,
            rttvarUs = 1_480, inflightPackets = 31, inflightBytes = 37_000, deliveredKbps = 2_768,
        )
        assertEquals(
            "wifi alive*, rtt 12.3±1.5 ms, flight 31/36 KiB, 2768 kbit/s, loss 0.4%, video 50%",
            linkStatusText(l),
        )
        // Before the first RTT sample, and a dead standby link.
        val cell = l.copy(
            kind = LinkKind.CELLULAR, alive = false, primary = false, srttUs = 0, inflightPackets = 0, inflightBytes = 0,
            deliveredKbps = 0, lossPermille = 0, videoSharePermille = 0,
        )
        assertEquals("cell dead, rtt -, flight 0/0 KiB, 0 kbit/s, loss 0.0%, video 0%", linkStatusText(cell))
    }

    @Test
    fun `link status line marks a link held at, over or capped by its limit`() {
        val l = SenderLinkStats(
            linkId = 1, kind = LinkKind.CELLULAR, alive = true, primary = false, srttUs = 40_000, rttSamples = 9,
            lastRxAgeUs = 0, dataSent = 100, videoSent = 10, retransmits = 0, nacked = 0, lossPermille = 0,
            videoSharePermille = 100, received = 10, ingestRttUs = 0, ingestLossPermyriad = 0, ingestRecvKbps = 0,
            datagramsSent = 0, bytesSent = 0, sendErrors = 0, rebinds = 0,
            rttvarUs = 2_000, inflightPackets = 3, inflightBytes = 3_600, deliveredKbps = 600,
            limitPercent = 10,
        )
        val base = "cell alive, rtt 40.0±2.0 ms, flight 3/3 KiB, 600 kbit/s, loss 0.0%, video 10%"
        assertEquals("$base, max 10%", linkStatusText(l))
        assertEquals("$base, max 10% held", linkStatusText(l.copy(limitState = LimitState.HELD)))
        assertEquals("$base, max 10% over", linkStatusText(l.copy(limitState = LimitState.OVER)))
        assertEquals("$base, max 10% capped", linkStatusText(l.copy(limitState = LimitState.CAPPED)))
        assertEquals("$base, max 0%", linkStatusText(l.copy(limitPercent = 0)))
        // No limit: nothing added.
        assertEquals(base, linkStatusText(l.copy(limitPercent = 100, limitState = LimitState.HELD)))
    }

    @Test
    fun `max share slider text and the keep switch label`() {
        assertEquals("Wi-Fi: no limit", linkLimitText(LinkTransport.WIFI, 100))
        assertEquals("Cellular: max 10%", linkLimitText(LinkTransport.CELLULAR, 10))
        assertEquals("USB / Ethernet: off", linkLimitText(LinkTransport.ETHERNET, 0))
        assertTrue(KEEP_LIMIT_LABEL.length < 80)
    }

    @Test
    fun `bitrate held by the link limits says so`() {
        val v = LongArray(SenderStats.LEN).also { it[38] = 600; it[39] = 3 }
        assertEquals("600 kbit/s (link limit)", bitrateTargetText(SenderStats.from(v)!!))
    }

    @Test
    fun `link share slider text names the link kind and its share`() {
        assertEquals("Wi-Fi: 90", linkShareText(LinkTransport.WIFI, 90))
        assertEquals("Cellular: 0", linkShareText(LinkTransport.CELLULAR, 0))
        assertEquals("USB / Ethernet: 100", linkShareText(LinkTransport.ETHERNET, 100))
    }
}
