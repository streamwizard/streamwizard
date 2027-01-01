package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.RefreshFailureKind
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.UplinkState
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** [SessionRecovery] with a fake clock: [now] in ms, network times converted to µs. */
class SessionRecoveryTest {

    private var now = 0L
    private val r = SessionRecovery()

    private fun network(usable: Boolean, sinceMs: Long = now) = r.onNetwork(NetworkStatus(usable, sinceMs * 1_000))

    /** Polls every 100 ms up to [untilMs]; the times at which a request was made. */
    private fun run(untilMs: Long, beforeEach: () -> Unit = {}): List<Long> {
        val requests = mutableListOf<Long>()
        while (now < untilMs) {
            now += 100
            beforeEach()
            if (r.poll(now)) requests += now
        }
        return requests
    }

    /** A stream that ran on a connected sender from 0 to 10 s, with a usable network since long before. */
    private fun connectedStream() {
        r.reset(0)
        network(true, sinceMs = -60_000)
        now = 10_000
        r.onUplink(UplinkState.CONNECTED, now)
    }

    /** The sender says disconnected and stays so past the stall grace. */
    private fun silent() {
        r.onUplink(UplinkState.DISCONNECTED, now)
        now += SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS
    }

    @Test
    fun `nothing happens while the sender is connected`() {
        connectedStream()
        assertEquals(emptyList<Long>(), run(70_000))
        assertEquals(RecoveryState.NONE, r.state(now))
    }

    @Test
    fun `no request before the ingest is silent for 3 s and the network usable for 3 s`() {
        r.reset(0)
        network(true, sinceMs = 0)
        r.onUplink(UplinkState.CONNECTING, now) // a session that is never answered
        assertFalse(r.poll(2_999))
        assertTrue(r.poll(3_000))

        // The other way round: silent for long, network back only now.
        val s = SessionRecovery()
        s.reset(0)
        s.onUplink(UplinkState.DISCONNECTED, now)
        s.onNetwork(NetworkStatus(usable = false, sinceUs = 0))
        assertFalse(s.poll(20_000))
        assertEquals(RecoveryState.WAITING_FOR_NETWORK, s.state(20_000))
        s.onNetwork(NetworkStatus(usable = true, sinceUs = 20_000_000))
        assertFalse(s.poll(22_999))
        assertEquals("usable, but not for 3 s yet", RecoveryState.WAITING_FOR_NETWORK, s.state(22_999))
        assertTrue(s.poll(23_000))
        assertEquals(RecoveryState.NEW_SESSION, s.state(23_000))
    }

    @Test
    fun `a network outage after which the old session answers causes no request`() {
        connectedStream()
        // Network gone at 10 s; the sender says disconnected 3 s after the last answer.
        network(false)
        val requests = run(30_000) {
            if (now == 13_000L) r.onUplink(UplinkState.DISCONNECTED, now)
            if (now == 20_000L) network(true) // back after 10 s
            if (now == 21_000L) r.onUplink(UplinkState.CONNECTED, now) // the old session answers
        }
        assertEquals(emptyList<Long>(), requests)
        assertEquals(RecoveryState.NONE, r.state(now))
    }

    @Test
    fun `the state shows waiting for network during an outage and never connected`() {
        connectedStream()
        network(false)
        r.onUplink(UplinkState.DISCONNECTED, now)
        assertEquals(RecoveryState.WAITING_FOR_NETWORK, r.state(now))
        network(true)
        assertEquals(RecoveryState.WAITING_FOR_NETWORK, r.state(now + 2_000))
        r.onUplink(UplinkState.CONNECTED, now)
        assertEquals(RecoveryState.NONE, r.state(now + 2_000))
    }

    @Test
    fun `a refused session leads to exactly one request, then the switch`() {
        connectedStream()
        silent() // the restarted ingest does not answer
        val first = run(30_000)
        assertEquals(listOf(17_100L), first)
        assertEquals(RecoveryState.NEW_SESSION, r.state(now))

        r.onSwitched(now)
        assertEquals(1, r.switches)
        assertEquals("the new sender is connecting", RecoveryState.NEW_SESSION, r.state(now))
        val switchedAt = now
        val more = run(switchedAt + 500) // the new session answers within 500 ms
        r.onUplink(UplinkState.CONNECTED, now)
        assertEquals(RecoveryState.NONE, r.state(now))
        assertEquals(emptyList<Long>(), more + run(now + 120_000))
        assertEquals(1, r.switches)
    }

    @Test
    fun `once requested it stays committed even when the old session answers again`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onUplink(UplinkState.CONNECTED, now) // the old sender, while the request runs
        assertEquals(RecoveryState.NEW_SESSION, r.state(now))
        r.onSwitched(now + 200)
        assertEquals(RecoveryState.NEW_SESSION, r.state(now + 200))
    }

    @Test
    fun `failed requests back off 3, 6, 12, 24, 30 s and never overlap`() {
        connectedStream()
        r.onUplink(UplinkState.DISCONNECTED, now)
        val requests = mutableListOf<Long>()
        while (now < 200_000) {
            now += 100
            if (r.poll(now)) {
                requests += now
                assertFalse("one request in flight", r.poll(now))
                assertFalse("one request in flight", r.poll(now + 60_000))
                now += 500 // the request takes 500 ms, then fails
                r.onRequestFailed(now)
                assertEquals(RecoveryState.NEW_SESSION, r.state(now))
            }
        }
        val gaps = requests.zipWithNext { a, b -> b - a - 500 }
        assertEquals(listOf(3_000L, 6_000L, 12_000L, 24_000L, 30_000L, 30_000L), gaps.take(6))
        assertTrue(gaps.all { it <= 30_000L })
        assertEquals(requests.size, r.failures)
        assertThrows(IllegalStateException::class.java) { r.onRequestFailed(now) }
    }

    @Test
    fun `a new session that stays silent counts as a failed attempt for the backoff`() {
        connectedStream()
        r.onUplink(UplinkState.DISCONNECTED, now)
        val requests = mutableListOf<Long>()
        while (now < 70_000) {
            now += 100
            if (r.poll(now)) {
                requests += now
                r.onSwitched(now)
                r.onUplink(UplinkState.CONNECTING, now) // never answered: the ingest is still down
            }
        }
        val gaps = requests.zipWithNext { a, b -> b - a }
        assertEquals(listOf(3_000L, 6_000L, 12_000L, 24_000L), gaps)
        assertEquals(requests.size, r.switches)
    }

    @Test
    fun `a connected sender restarts the backoff`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now)
        now += 3_000
        assertTrue(r.poll(now))
        r.onSwitched(now)
        r.onUplink(UplinkState.CONNECTED, now)
        assertEquals(0L, r.backoffMs(0))
        now += 60_000
        silent() // the next ingest restart
        assertTrue("no backoff left over", r.poll(now))
    }

    @Test
    fun `retry-after of a rate limit is waited out`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, retryAfterMs = 20_000)
        assertFalse(r.poll(now + 19_999))
        assertTrue(r.poll(now + 20_000))
    }

    @Test
    fun `a network change resets the 3 s timer`() {
        r.reset(0)
        r.onUplink(UplinkState.DISCONNECTED, now)
        network(true, sinceMs = 0)
        assertFalse(r.poll(2_000))
        network(true, sinceMs = 2_000) // Wi-Fi to cellular: another default network
        assertFalse(r.poll(4_999))
        network(false, sinceMs = 4_000) // lost validation
        network(true, sinceMs = 4_500)
        assertFalse(r.poll(7_499))
        assertTrue(r.poll(7_500))
    }

    @Test
    fun `a not-signed-in failure pauses until the token health is fresh again`() {
        val expires = Instant.parse("2026-11-22T12:00:00Z")
        connectedStream()
        r.onTokenHealth(TokenHealth.Ok(expires))
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, loginExpired = true)
        assertEquals(RecoveryState.LOGIN_EXPIRED, r.state(now))
        assertFalse(r.poll(now + 120_000))
        r.onTokenHealth(TokenHealth.Expired(expires, RefreshFailureKind.NETWORK, expires))
        assertFalse(r.poll(now + 120_000))
        r.onTokenHealth(TokenHealth.Ok(expires)) // the same session again: not a refresh
        assertFalse(r.poll(now + 120_000))
        r.onTokenHealth(TokenHealth.Ok(expires.plusSeconds(3_600))) // refreshed
        assertEquals(RecoveryState.NEW_SESSION, r.state(now + 120_000))
        assertTrue(r.poll(now + 120_000))
    }

    @Test
    fun `a sender that fails or is still connecting after 3 s counts as silent`() {
        r.reset(0)
        network(true, sinceMs = -10_000)
        r.onUplink(UplinkState.FAILED, now)
        assertTrue(r.answerLost(0))
        r.onUplink(UplinkState.CONNECTING, now)
        assertFalse(r.answerLost(2_999))
        assertTrue(r.answerLost(3_000))
        r.onUplink(UplinkState.CONNECTED, now)
        assertFalse(r.answerLost(100_000))
    }

    @Test
    fun `backoff doubles from 3 s up to 30 s`() {
        assertEquals(listOf(0L, 3_000L, 6_000L, 12_000L, 24_000L, 30_000L, 30_000L), (0..6).map(r::backoffMs))
        assertEquals(30_000L, r.backoffMs(1_000))
    }

    /**
     * SWIRL-35/138: Wi-Fi drops while cellular is a live link. The default network switches (not
     * usable, then cellular usable again), the sender stays connected over cellular: no new
     * session.
     */
    @Test
    fun `wifi lost with a live cellular link never asks for a new session`() {
        connectedStream()
        r.onLinksAlive(2)
        val requests = run(60_000) {
            when (now) {
                20_000L -> {
                    network(false) // Wi-Fi gone
                    r.onLinksAlive(1) // cellular still answers
                }
                20_400L -> network(true) // cellular is the default network now
            }
        }
        assertEquals(emptyList<Long>(), requests)
        assertEquals(RecoveryState.NONE, r.state(now))
    }

    /** A live link means the ingest answers, whatever the session state reads. */
    @Test
    fun `a live link holds off a request, a failed sender does not`() {
        connectedStream()
        r.onUplink(UplinkState.DISCONNECTED, now)
        r.onLinksAlive(1)
        assertFalse(r.answerLost(now))
        assertEquals(emptyList<Long>(), run(20_000))
        // All links dead: the usual rule (silent and network stable) asks at once.
        r.onLinksAlive(0)
        assertTrue(r.poll(now))

        val f = SessionRecovery()
        f.reset(0)
        f.onNetwork(NetworkStatus(usable = true, sinceUs = -60_000_000))
        f.onUplink(UplinkState.FAILED, now) // e.g. transmit counter exhausted
        f.onLinksAlive(2)
        assertTrue(f.poll(10_000))
    }

    @Test
    fun `a switch forgets the old sender's live links`() {
        connectedStream()
        silent()
        r.onLinksAlive(0)
        assertTrue(r.poll(now))
        r.onLinksAlive(2) // the old sender's last numbers
        r.onSwitched(now)
        r.onUplink(UplinkState.CONNECTING, now)
        // The new session stays silent: lost again after 3 s (the backoff is 3 s too).
        val requests = run(now + 5_000)
        assertEquals(listOf(20_000L), requests)
    }

    @Test
    fun `a stall after a connected session waits 10 s of silence with a stable network`() {
        connectedStream() // the last answer at 10 s
        r.onUplink(UplinkState.CONNECTED, 13_000) // connected until the 3 s idle timeout
        r.onUplink(UplinkState.DISCONNECTED, 13_000)
        assertFalse(r.poll(13_000))
        assertFalse(r.poll(19_500))
        assertEquals("the sender's own state shows", RecoveryState.NONE, r.state(19_500))
        assertTrue(r.poll(20_000))
    }

    @Test
    fun `a failed sender asks at once, also after a connected session`() {
        connectedStream()
        r.onUplink(UplinkState.FAILED, now)
        assertTrue(r.poll(now))
    }

    @Test
    fun `a returning network clears the backoff wait but keeps the count`() {
        connectedStream()
        silent()
        repeat(4) {
            assertTrue(r.poll(now))
            r.onRequestFailed(now)
            now += r.backoffMs(it + 1)
        }
        assertTrue(r.poll(now))
        r.onRequestFailed(now) // the fifth: 30 s wait
        network(false, sinceMs = now + 1_000)
        network(true, sinceMs = now + 2_000) // back
        assertFalse("not stable yet", r.poll(now + 4_999))
        assertTrue("wait cleared", r.poll(now + 5_000))
        now += 5_000
        r.onRequestFailed(now)
        network(true, sinceMs = now - 3_000) // the same status again: nothing changes
        assertFalse("the count is kept: 30 s", r.poll(now + 29_999))
        assertTrue(r.poll(now + 30_000))
    }

    @Test
    fun `an unknown outcome stays committed when the old sender connects`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, unknown = true) // timed out: the server may have revoked ours
        now += 500
        r.onUplink(UplinkState.CONNECTED, now) // the old sender reconnects
        assertEquals("the stream flows", RecoveryState.NONE, r.state(now))
        assertFalse("backoff", r.poll(now))
        now += 2_500
        assertTrue("requests although connected", r.poll(now))
        assertEquals("no reconnecting while the stream flows", RecoveryState.NONE, r.state(now))
        r.onSwitched(now)
        r.onUplink(UplinkState.CONNECTED, now + 500)
        assertEquals(emptyList<Long>(), run(now + 60_000))
        assertEquals(RecoveryState.NONE, r.state(now))
    }

    @Test
    fun `a definite failure ends recovery when the old sender connects`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now) // e.g. 503 or 403: no session was created
        r.onUplink(UplinkState.CONNECTED, now + 500)
        assertEquals(emptyList<Long>(), run(now + 60_000))
        assertEquals(RecoveryState.NONE, r.state(now))
    }

    /**
     * Field test (SWIRL-496): cellular stalls with Android's network usable and unchanged.
     * A 5 s stall keeps the session; the long one (from 80 s) asks 7 s after the last connected
     * report at 82.9 s, about 10 s of silence.
     */
    @Test
    fun `cellular stalls on the walk keep the session for 10 s`() {
        r.reset(0)
        network(true, sinceMs = -60_000)
        // Connected until 63 s, disconnected (stall from 60 s) until 65 s, connected until 83 s, then silent.
        val requests = run(120_000) {
            r.onUplink(if (now in 63_000 until 65_000 || now >= 83_000) UplinkState.DISCONNECTED else UplinkState.CONNECTED, now)
        }
        assertEquals(listOf(89_900L), requests)
    }

    @Test
    fun `a retry-after survives a network return`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, retryAfterMs = 60_000)
        network(false, sinceMs = now + 1_000)
        network(true, sinceMs = now + 2_000)
        assertFalse(r.poll(now + 59_999))
        assertTrue(r.poll(now + 60_000))
    }

    @Test
    fun `a flapping network clears the wait once`() {
        val f = SessionRecovery(backoffInitialMs = 20_000, backoffMaxMs = 60_000)
        f.reset(0)
        f.onNetwork(NetworkStatus(usable = true, sinceUs = -60_000_000))
        f.onUplink(UplinkState.FAILED, 0)
        assertTrue(f.poll(10_000))
        f.onRequestFailed(10_000) // wait until 30 s
        val flaps = listOf(12_000L, 16_000L, 20_000L, 24_000L, 28_000L)
        val requests = mutableListOf<Long>()
        var t = 10_000L
        while (t < 100_000) {
            t += 100
            if (t in flaps) f.onNetwork(NetworkStatus(usable = true, sinceUs = t * 1_000)) // revalidated: a new status
            if (f.poll(t)) {
                requests += t
                f.onRequestFailed(t) // the ingest is still down
            }
        }
        // One early request 3 s after the first change; then the 40 s backoff.
        assertEquals(listOf(15_000L, 55_000L), requests)
    }

    @Test
    fun `a switch forgets the old sender's connected time`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onUplink(UplinkState.CONNECTED, now + 900) // the old sender, while the request runs
        r.onSwitched(now + 1_000)
        r.onUplink(UplinkState.DISCONNECTED, now + 4_500)
        assertTrue("lost at once after the 3 s backoff, not 7 s after the old answer", r.poll(now + 4_500))
    }

    @Test
    fun `another phone that is live ends recovery, whatever the sender and the network do`() {
        connectedStream()
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, unknown = true) // committed
        now += r.backoffMs(1)
        assertTrue(r.poll(now))
        r.onRequestFailed(now, liveElsewhere = true)
        assertEquals(RecoveryState.LIVE_ELSEWHERE, r.state(now))
        for (state in listOf(UplinkState.CONNECTED, UplinkState.DISCONNECTED, UplinkState.FAILED)) {
            r.onUplink(state, now)
            network(false)
            network(true)
            assertEquals("$state", emptyList<Long>(), run(now + 120_000))
            assertEquals("$state", RecoveryState.LIVE_ELSEWHERE, r.state(now))
        }
        r.reset(now)
        assertEquals("a new stream starts clean", RecoveryState.NONE, r.state(now))
    }

    @Test
    fun `taking the stream back asks once, also with a connected sender, and waits for the network`() {
        connectedStream()
        r.takeOver()
        assertFalse("only while another phone is live", r.takingOver)
        silent()
        assertTrue(r.poll(now))
        r.onRequestFailed(now, liveElsewhere = true)
        network(false)
        r.takeOver()
        r.onUplink(UplinkState.CONNECTED, now) // the ingest still has the revoked session
        assertEquals(RecoveryState.WAITING_FOR_NETWORK, r.state(now))
        assertFalse(r.poll(now + 10_000))
        now += 10_000
        network(true)
        now += SessionRecovery.NETWORK_STABLE_MS
        assertTrue(r.poll(now))
        assertTrue(r.takingOver)
        r.onSwitched(now)
        assertFalse(r.takingOver)
        r.onUplink(UplinkState.CONNECTED, now)
        assertEquals(RecoveryState.NONE, r.state(now))
    }
}
