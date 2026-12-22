package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.RefreshFailureKind
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.UplinkState
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** [SessionRenewal] with a fake clock: [now] in ms. */
class SessionRenewalTest {

    private var now = 0L
    private val r = SessionRenewal()
    private val id = "9f3c2a71e04b5d18"

    /** Polls every 100 ms up to [untilMs]; the requests made, with their times. */
    private fun run(untilMs: Long, beforeEach: () -> Unit = {}): List<Pair<Long, SessionRenewal.Request>> {
        val requests = mutableListOf<Pair<Long, SessionRenewal.Request>>()
        while (now < untilMs) {
            now += 100
            beforeEach()
            r.poll(now)?.let { requests += now to it }
        }
        return requests
    }

    /** Polls every 100 ms up to [untilMs] and stops at the first request. */
    private fun nextRequest(untilMs: Long): Pair<Long, SessionRenewal.Request>? {
        while (now < untilMs) {
            now += 100
            r.poll(now)?.let { return now to it }
        }
        return null
    }

    /** A stream whose create answer came at 0 with [expiresInS], on a connected sender. */
    private fun connected(expiresInS: Long) {
        r.start(0, id, expiresInS)
        r.onUplink(UplinkState.CONNECTED)
    }

    @Test
    fun `a 24 h session is renewed 1 h before its end`() {
        connected(86_400)
        val due = 23 * 3_600_000L
        assertNull(r.poll(due - 1))
        assertEquals(due, r.nextAttemptAtMs)
        assertEquals(RenewalState.SCHEDULED, r.state(due - 1))
        val req = r.poll(due)
        assertEquals(SessionRenewal.Request(1, id), req)
        assertEquals(RenewalState.IN_FLIGHT, r.state(due))
        assertNull(r.nextAttemptAtMs)

        // Success: the next one 23 h after the answer, from the new expires_in.
        r.onRenewed(req!!, due + 300, 86_400)
        assertEquals(1, r.renewals)
        assertEquals(0, r.renewFailures)
        assertEquals(due + 300 + due, r.nextAttemptAtMs)
        assertNull(r.poll(due + 300 + due - 1))
        assertNotNull(r.poll(due + 300 + due))
    }

    @Test
    fun `short lifetimes renew at half`() {
        connected(20)
        assertNull(r.poll(9_999))
        assertNotNull(r.poll(10_000))

        // Two hours: half is more than 1 h, so 1 h before the end.
        val s = SessionRenewal()
        s.start(1_000, id, 7_200)
        s.onUplink(UplinkState.CONNECTED)
        assertEquals(1_000 + 3_600_000L, s.nextAttemptAtMs)

        // A zero lifetime (or a clamped negative one) is due at once.
        val z = SessionRenewal()
        z.start(500, id, 0)
        z.onUplink(UplinkState.CONNECTED)
        assertNotNull(z.poll(500))
        val n = SessionRenewal()
        n.start(500, id, -5)
        assertEquals(500L, n.nextAttemptAtMs)
    }

    @Test
    fun `nothing is requested while the sender is not connected, and it waits until it is`() {
        r.start(0, id, 20)
        for (state in listOf(UplinkState.STARTING, UplinkState.CONNECTING, UplinkState.DISCONNECTED, UplinkState.FAILED, UplinkState.STOPPED)) {
            r.onUplink(state)
            assertNull(state.name, r.poll(15_000))
        }
        assertEquals(RenewalState.WAITING, r.state(15_000))
        r.onUplink(UplinkState.CONNECTED)
        assertEquals(RenewalState.SCHEDULED, r.state(15_000))
        assertNotNull("renewed once connected again", r.poll(15_000))
    }

    @Test
    fun `nothing is requested while recovery replaces the session`() {
        connected(20)
        r.onReplacing(true)
        assertEquals(emptyList<Pair<Long, SessionRenewal.Request>>(), run(30_000))
        assertEquals(RenewalState.WAITING, r.state(now))
        r.onReplacing(false)
        assertNotNull(r.poll(now))
    }

    @Test
    fun `failures back off 5, 10, 20, 40, then 60 s`() {
        connected(20)
        var req = r.poll(10_000)!!
        now = 10_000
        val gaps = mutableListOf<Long>()
        repeat(7) {
            r.onFailed(req, now)
            val at = now
            val next = nextRequest(now + 120_000)!!
            gaps += next.first - at
            req = next.second
        }
        assertEquals(listOf(5_000L, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000), gaps)
        assertEquals(7, r.renewFailures)
        assertEquals(0, r.renewals)
    }

    @Test
    fun `success resets the backoff`() {
        connected(20)
        val first = r.poll(10_000)!!
        r.onFailed(first, 10_000)
        val second = r.poll(15_000)!!
        r.onFailed(second, 15_000)
        val third = r.poll(25_000)!!
        r.onRenewed(third, 25_000, 20)
        // Due 10 s after the answer; then a failure waits 5 s again, not 20.
        val fourth = r.poll(35_000)!!
        r.onFailed(fourth, 35_000)
        assertNull(r.poll(39_999))
        assertNotNull(r.poll(40_000))
    }

    @Test
    fun `a 429 waits out a Retry-After longer than the backoff`() {
        connected(20)
        val req = r.poll(10_000)!!
        r.onFailed(req, 10_000, retryAfterMs = 30_000)
        assertNull(r.poll(39_999))
        assertEquals(40_000L, r.nextAttemptAtMs)
        val next = r.poll(40_000)!!
        // A shorter Retry-After does not cut the 10 s backoff.
        r.onFailed(next, 40_000, retryAfterMs = 1_000)
        assertNull(r.poll(49_999))
        assertNotNull(r.poll(50_000))
    }

    @Test
    fun `a request older than 10 s counts as failed`() {
        connected(20)
        val req = r.poll(10_000)!!
        assertNull(r.poll(19_999))
        assertEquals(0, r.renewFailures)
        assertNull("timed out now, backoff starts", r.poll(20_000))
        assertEquals(1, r.renewFailures)
        assertEquals(RenewalState.SCHEDULED, r.state(20_000))
        // Its late answer is ignored.
        r.onRenewed(req, 20_100, 86_400)
        assertEquals(0, r.renewals)
        assertNotNull(r.poll(25_000))
    }

    @Test
    fun `at most one request in flight`() {
        connected(20)
        assertNotNull(r.poll(10_000))
        now = 10_000
        assertEquals("none until it times out", emptyList<Pair<Long, SessionRenewal.Request>>(), run(19_900))
    }

    @Test
    fun `a 404 stops renewing for this session`() {
        connected(20)
        val req = r.poll(10_000)!!
        r.onGone(req)
        assertEquals(RenewalState.STOPPED, r.state(10_000))
        assertNull(r.nextAttemptAtMs)
        now = 10_000
        assertEquals(emptyList<Pair<Long, SessionRenewal.Request>>(), run(600_000))
        assertEquals(1, r.renewFailures)
    }

    @Test
    fun `a 401 pauses until the token health is a different Ok, and counts toward the backoff`() {
        val before = TokenHealth.Ok(Instant.parse("2026-11-23T12:00:00Z"))
        r.onTokenHealth(before)
        connected(20)
        val req = r.poll(10_000)!!
        r.onNotSignedIn(req, 10_000)
        assertEquals(RenewalState.LOGIN_PAUSED, r.state(10_000))
        now = 10_000
        // Never repeated: not with the same token health, not while refreshing fails.
        assertEquals(emptyList<Pair<Long, SessionRenewal.Request>>(), run(300_000))
        r.onTokenHealth(TokenHealth.Retrying(Instant.parse("2026-11-23T12:30:00Z"), RefreshFailureKind.NETWORK, Instant.parse("2026-11-23T13:00:00Z")))
        r.onTokenHealth(before)
        assertNull(r.poll(now + 100))
        assertEquals(RenewalState.LOGIN_PAUSED, r.state(now))

        // A refresh: resumes at once (the 5 s backoff is long over).
        r.onTokenHealth(TokenHealth.Ok(Instant.parse("2026-11-23T13:00:00Z")))
        val next = r.poll(now + 100)
        assertNotNull(next)
        assertEquals(1, r.renewFailures)

        // A second 401 right after a refresh waits for the next token and the 10 s backoff.
        r.onNotSignedIn(next!!, now + 100)
        r.onTokenHealth(TokenHealth.Ok(Instant.parse("2026-11-23T14:00:00Z")))
        assertNull(r.poll(now + 100 + 9_999))
        assertNotNull(r.poll(now + 100 + 10_000))
    }

    @Test
    fun `start resets the counters and the schedule`() {
        connected(20)
        val a = r.poll(10_000)!!
        r.onRenewed(a, 10_000, 20)
        val b = r.poll(20_000)!!
        r.onFailed(b, 20_000)
        assertEquals(1, r.renewals)
        assertEquals(1, r.renewFailures)

        r.start(100_000, "0123456789abcdef", 86_400)
        assertEquals(0, r.renewals)
        assertEquals(0, r.renewFailures)
        assertNull("a new sender is not connected yet", r.poll(100_000 + 23 * 3_600_000L))
        r.onUplink(UplinkState.CONNECTED)
        assertEquals(SessionRenewal.Request(3, "0123456789abcdef"), r.poll(100_000 + 23 * 3_600_000L))
    }

    @Test
    fun `a recovery switch keeps the counters and schedules from the new session`() {
        connected(20)
        val a = r.poll(10_000)!!
        r.onRenewed(a, 10_000, 20)
        val b = r.poll(20_000)!!
        r.onGone(b)
        assertEquals(RenewalState.STOPPED, r.state(20_000))

        r.switchTo(25_000, "0123456789abcdef", 40)
        assertEquals(1, r.renewals)
        assertEquals(1, r.renewFailures)
        assertEquals(RenewalState.SCHEDULED, r.state(25_000))
        assertEquals(45_000L, r.nextAttemptAtMs)
        r.onUplink(UplinkState.CONNECTED)
        assertNull(r.poll(44_999))
        assertEquals("0123456789abcdef", r.poll(45_000)?.sessionId)
    }

    @Test
    fun `an outcome for a request other than the one in flight is ignored`() {
        connected(20)
        val old = r.poll(10_000)!!
        r.switchTo(12_000, "0123456789abcdef", 20)
        r.onUplink(UplinkState.CONNECTED)
        // The old session's answers after the switch change nothing.
        r.onRenewed(old, 12_100, 86_400)
        r.onFailed(old, 12_100, 60_000)
        r.onGone(old)
        r.onNotSignedIn(old, 12_100)
        assertEquals(0, r.renewals)
        assertEquals(0, r.renewFailures)
        assertEquals(RenewalState.SCHEDULED, r.state(12_100))
        val req = r.poll(22_000)!!
        assertNotEquals(old, req)
        // And an outcome reported twice counts once.
        r.onRenewed(req, 22_100, 20)
        r.onRenewed(req, 22_200, 86_400)
        assertEquals(1, r.renewals)
        assertEquals(32_100L, r.nextAttemptAtMs)
    }

    @Test
    fun `nothing without a session`() {
        r.onUplink(UplinkState.CONNECTED)
        assertNull(r.poll(1_000_000))
        assertEquals(RenewalState.IDLE, r.state(0))
        assertNull(r.nextAttemptAtMs)
        connected(20)
        r.clear()
        assertNull(r.poll(1_000_000))
        assertEquals(RenewalState.IDLE, r.state(0))
    }

    @Test
    fun `backoff values`() {
        assertEquals(listOf(0L, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000), (0..6).map(r::backoffMs))
    }
}
