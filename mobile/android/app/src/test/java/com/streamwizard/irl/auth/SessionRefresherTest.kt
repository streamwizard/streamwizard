package com.streamwizard.irl.auth

import java.io.IOException
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Wall clock the test moves by hand. */
class FakeClock(var now: Instant) : Clock() {
    override fun instant(): Instant = now
    override fun getZone(): ZoneId = ZoneOffset.UTC
    override fun withZone(zone: ZoneId?): Clock = this
}

@OptIn(ExperimentalCoroutinesApi::class)
class SessionRefresherTest {

    private val t0 = Instant.parse("2026-11-21T12:00:00Z")
    private val clock = FakeClock(t0)

    private class Rejected : Exception()

    /** A session that expires at [expiresAt]; [refresh] hands out "token-N" valid for [lifetimeS]. */
    private inner class FakeSession(
        var token: String? = "token-1",
        var expiresAt: Instant? = t0.plusSeconds(3_600),
        val lifetimeS: Long = 3_600,
    ) : RefreshableSession {
        var refreshes = 0
        var failWith: Exception? = null
        var gate: CompletableDeferred<Unit>? = null

        override fun accessToken() = token
        override fun expiresAt() = expiresAt
        override fun lifetime(): Duration? = expiresAt?.let { Duration.ofSeconds(lifetimeS) }
        override suspend fun refresh() {
            refreshes++
            gate?.await()
            failWith?.let { throw it }
            token = "token-${refreshes + 1}"
            expiresAt = clock.now.plusSeconds(lifetimeS)
        }
    }

    private val started = mutableListOf<RefreshReason>()
    private val failed = mutableListOf<Pair<RefreshReason, RefreshError>>()

    private fun refresher(session: RefreshableSession) = SessionRefresher(
        session = session,
        clock = clock,
        listener = object : SessionRefresher.Listener {
            override fun onRefreshStarting(reason: RefreshReason) {
                started += reason
            }

            override fun onRefreshFailed(reason: RefreshReason, error: RefreshError, cause: Throwable, at: Instant) {
                failed += reason to error
            }
        },
        classify = { e -> if (e is Rejected) RefreshError(RefreshFailureKind.REJECTED, 400) else classifyRefreshError(e) },
    )

    @Test
    fun `the watchdog leaves a fresh token alone`() = runTest {
        val session = FakeSession()
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_600 - 301)
        assertEquals(WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        assertEquals(0, session.refreshes)
    }

    @Test
    fun `the watchdog refreshes with less than 5 minutes left`() = runTest {
        val session = FakeSession()
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_600 - 299)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
        assertEquals(1, session.refreshes)
        assertEquals(listOf(RefreshReason.WATCHDOG), started)
        assertEquals("the new token is fresh again", WatchdogResult.FRESH, r.refreshIfExpiringSoon())
    }

    @Test
    fun `the watchdog refreshes an expired token, e g after the CPU slept past the expiry`() = runTest {
        val session = FakeSession()
        val r = refresher(session)
        clock.now = t0.plusSeconds(5_000)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
    }

    @Test
    fun `no session, no refresh`() = runTest {
        val session = FakeSession(token = null, expiresAt = null)
        val r = refresher(session)
        assertEquals(WatchdogResult.NO_SESSION, r.refreshIfExpiringSoon())
        assertNull(r.refreshAfter401("old"))
        assertEquals(0, session.refreshes)
    }

    @Test
    fun `a failed watchdog refresh is reported and retried next round`() = runTest {
        val session = FakeSession().apply { failWith = IOException("offline") }
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_500)
        assertEquals(WatchdogResult.FAILED, r.refreshIfExpiringSoon())
        assertEquals(listOf(RefreshReason.WATCHDOG to RefreshError(RefreshFailureKind.NETWORK)), failed)
        assertEquals(WatchdogResult.FAILED, r.refreshIfExpiringSoon())
        session.failWith = null
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
        assertEquals(3, session.refreshes)
    }

    @Test
    fun `after a rejected refresh the watchdog stops trying for that session`() = runTest {
        val session = FakeSession().apply { failWith = Rejected() }
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_500)
        assertEquals(WatchdogResult.FAILED, r.refreshIfExpiringSoon())
        assertEquals(WatchdogResult.GAVE_UP, r.refreshIfExpiringSoon())
        assertEquals(1, session.refreshes)
        // A new session (signed in again) is watched again.
        session.failWith = null
        session.expiresAt = t0.plusSeconds(3_550)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
    }

    @Test
    fun `concurrent watchdog and 401 refresh send one request`() = runTest {
        val session = FakeSession().apply { gate = CompletableDeferred() }
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_500)
        val watchdog = async { r.refreshIfExpiringSoon() }
        runCurrent() // the watchdog holds the lock and waits for the server
        val after401 = async { r.refreshAfter401("token-1") }
        val watchdog2 = async { r.refreshIfExpiringSoon() }
        runCurrent()
        session.gate!!.complete(Unit)
        assertEquals(WatchdogResult.REFRESHED, watchdog.await())
        assertEquals("gets the token the watchdog fetched", "token-2", after401.await())
        assertEquals("another refresh got there first", WatchdogResult.FRESH, watchdog2.await())
        assertEquals(1, session.refreshes)
    }

    @Test
    fun `after a failed 401 refresh the watchdog retries every round, not only inside the margin`() = runTest {
        val session = FakeSession().apply { failWith = IOException("offline") }
        val r = refresher(session)
        clock.now = t0.plusSeconds(60) // almost an hour left: no margin yet
        assertNull(r.refreshAfter401("token-1"))
        clock.now = t0.plusSeconds(120)
        assertEquals("next round retries", WatchdogResult.FAILED, r.refreshIfExpiringSoon())
        session.failWith = null
        clock.now = t0.plusSeconds(180)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
        clock.now = t0.plusSeconds(240)
        assertEquals("success clears the retry", WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        assertEquals(3, session.refreshes)
    }

    @Test
    fun `a newer session ends the retry`() = runTest {
        val session = FakeSession().apply { failWith = IOException("offline") }
        val r = refresher(session)
        assertNull(r.refreshAfter401("token-1"))
        session.expiresAt = t0.plusSeconds(7_200) // e.g. supabase-kt's auto-refresh got through
        session.failWith = null
        assertEquals(WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        assertEquals(1, session.refreshes)
    }

    @Test
    fun `a rejected 401 refresh makes the watchdog give up on that session`() = runTest {
        val session = FakeSession().apply { failWith = Rejected() }
        val r = refresher(session)
        assertNull(r.refreshAfter401("token-1"))
        clock.now = t0.plusSeconds(3_500) // inside the margin: still no retry
        assertEquals(WatchdogResult.GAVE_UP, r.refreshIfExpiringSoon())
        assertEquals(1, session.refreshes)
    }

    @Test
    fun `the watchdog decision`() {
        val max = Duration.ofMinutes(5)
        val hour = Duration.ofSeconds(3_600)
        val exp = t0.plusSeconds(3_600)
        assertEquals(WatchdogAction.NO_SESSION, watchdogAction(null, null, t0, max, retryFor = exp, rejectedFor = null))
        assertEquals(WatchdogAction.FRESH, watchdogAction(exp, hour, t0, max, retryFor = null, rejectedFor = null))
        assertEquals(WatchdogAction.REFRESH, watchdogAction(exp, hour, t0.plusSeconds(3_400), max, retryFor = null, rejectedFor = null))
        assertEquals("retry outside the margin", WatchdogAction.REFRESH, watchdogAction(exp, hour, t0, max, retryFor = exp, rejectedFor = null))
        assertEquals("retry was for an older session", WatchdogAction.FRESH, watchdogAction(exp, hour, t0, max, retryFor = t0, rejectedFor = null))
        assertEquals(WatchdogAction.GIVE_UP, watchdogAction(exp, hour, t0.plusSeconds(3_400), max, retryFor = null, rejectedFor = exp))
    }

    @Test
    fun `the margin is 5 minutes but at most 10 percent of the lifetime`() {
        val max = Duration.ofMinutes(5)
        assertEquals(Duration.ofMinutes(5), watchdogMargin(Duration.ofSeconds(3_600), max))
        assertEquals(Duration.ofMinutes(5), watchdogMargin(Duration.ofSeconds(3_000), max))
        assertEquals(Duration.ofSeconds(30), watchdogMargin(Duration.ofSeconds(300), max))
        assertEquals("unknown lifetime", max, watchdogMargin(null, max))
        assertEquals(max, watchdogMargin(Duration.ZERO, max))
    }

    @Test
    fun `a 300 s token is refreshed only in its last 30 s`() = runTest {
        val session = FakeSession(expiresAt = t0.plusSeconds(300), lifetimeS = 300)
        val r = refresher(session)
        clock.now = t0.plusSeconds(240) // 60 s left: supabase-kt refreshed at 80 % already, or will
        assertEquals(WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        clock.now = t0.plusSeconds(270) // exactly 30 s left
        assertEquals(WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        clock.now = t0.plusSeconds(271)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
        assertEquals(1, session.refreshes)
        clock.now = t0.plusSeconds(331)
        assertEquals("the new 300 s token is fresh a minute later", WatchdogResult.FRESH, r.refreshIfExpiringSoon())
    }

    @Test
    fun `a 3600 s token keeps the 5 minute margin`() = runTest {
        val session = FakeSession()
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_300)
        assertEquals(WatchdogResult.FRESH, r.refreshIfExpiringSoon())
        clock.now = t0.plusSeconds(3_301)
        assertEquals(WatchdogResult.REFRESHED, r.refreshIfExpiringSoon())
    }

    @Test
    fun `after a 401 a newer token is returned without refreshing`() = runTest {
        val session = FakeSession(token = "token-9")
        val r = refresher(session)
        assertEquals("token-9", r.refreshAfter401("token-1"))
        assertEquals(0, session.refreshes)
    }

    @Test
    fun `after a 401 with the current token it refreshes`() = runTest {
        val session = FakeSession()
        val r = refresher(session)
        assertEquals("token-2", r.refreshAfter401("token-1"))
        assertEquals(listOf(RefreshReason.ON_401), started)
        session.failWith = IOException("offline")
        assertNull(r.refreshAfter401("token-2"))
        assertEquals(listOf(RefreshReason.ON_401 to RefreshError(RefreshFailureKind.NETWORK)), failed)
    }

    @Test
    fun `cancellation is not swallowed`() = runTest {
        val session = FakeSession().apply { failWith = CancellationException("stop") }
        val r = refresher(session)
        clock.now = t0.plusSeconds(3_500)
        val thrown = runCatching { r.refreshIfExpiringSoon() }.exceptionOrNull()
        assertTrue(thrown is CancellationException)
        assertTrue(failed.isEmpty())
    }

    @Test
    fun `refresh errors are classified by status`() {
        assertEquals(RefreshError(RefreshFailureKind.SERVER, 503), refreshErrorForStatus(503))
        assertEquals(RefreshError(RefreshFailureKind.SERVER, 599), refreshErrorForStatus(599))
        assertEquals(RefreshError(RefreshFailureKind.SERVER, 429), refreshErrorForStatus(429))
        assertEquals(RefreshError(RefreshFailureKind.SERVER, 408), refreshErrorForStatus(408))
        assertEquals(RefreshError(RefreshFailureKind.REJECTED, 400), refreshErrorForStatus(400))
        assertEquals(RefreshError(RefreshFailureKind.REJECTED, 401), refreshErrorForStatus(401))
        assertEquals(RefreshError(RefreshFailureKind.NETWORK), classifyRefreshError(IOException("x")))
        assertEquals(RefreshError(RefreshFailureKind.NETWORK), classifyRefreshError(IllegalStateException("x")))
    }
}
