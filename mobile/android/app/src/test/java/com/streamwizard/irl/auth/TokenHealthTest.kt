package com.streamwizard.irl.auth

import io.github.jan.supabase.auth.status.RefreshFailureCause
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserSession
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TokenHealthTest {

    private val zone = ZoneOffset.UTC
    private val t0 = Instant.parse("2026-11-21T12:00:00Z")
    private val expiry = t0.plusSeconds(3_600)
    private val ok = TokenHealth.Ok(expiry)

    private fun at(seconds: Long) = t0.plusSeconds(seconds)

    @Test
    fun `a session makes the health ok, loading keeps the state`() {
        assertEquals(ok, reduceTokenHealth(TokenHealth.Initializing, TokenEvent.SessionActive(expiry)))
        assertEquals(TokenHealth.Initializing, reduceTokenHealth(TokenHealth.Initializing, TokenEvent.Loading))
        assertEquals(ok, reduceTokenHealth(ok, TokenEvent.Loading))
    }

    @Test
    fun `no session is signed out`() {
        assertEquals(TokenHealth.SignedOut, reduceTokenHealth(TokenHealth.Initializing, TokenEvent.NoSession))
        assertEquals(TokenHealth.SignedOut, reduceTokenHealth(ok, TokenEvent.NoSession))
        val expired = TokenHealth.Expired(at(10), RefreshFailureKind.NETWORK, expiry)
        assertEquals(TokenHealth.SignedOut, reduceTokenHealth(expired, TokenEvent.NoSession))
    }

    @Test
    fun `a failure before expiry is retrying and keeps the first failure time`() {
        val first = reduceTokenHealth(ok, TokenEvent.RefreshFailed(at(100), RefreshFailureKind.NETWORK))
        assertEquals(TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry), first)
        val second = reduceTokenHealth(first, TokenEvent.RefreshFailed(at(110), RefreshFailureKind.SERVER))
        assertEquals(TokenHealth.Retrying(at(100), RefreshFailureKind.SERVER, expiry), second)
    }

    @Test
    fun `a failure at or after expiry is expired`() {
        assertEquals(
            TokenHealth.Expired(at(3_600), RefreshFailureKind.NETWORK, expiry),
            reduceTokenHealth(ok, TokenEvent.RefreshFailed(at(3_600), RefreshFailureKind.NETWORK)),
        )
        val retrying = TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry)
        val expired = reduceTokenHealth(retrying, TokenEvent.RefreshFailed(at(3_610), RefreshFailureKind.NETWORK))
        assertEquals(TokenHealth.Expired(at(100), RefreshFailureKind.NETWORK, expiry), expired)
        assertEquals(
            "still expired, newest cause",
            TokenHealth.Expired(at(100), RefreshFailureKind.SERVER, expiry),
            reduceTokenHealth(expired, TokenEvent.RefreshFailed(at(3_620), RefreshFailureKind.SERVER)),
        )
    }

    @Test
    fun `supabase-kt's refresh failure status means expired`() {
        val retrying = TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry)
        assertEquals(
            TokenHealth.Expired(at(100), RefreshFailureKind.SERVER, expiry),
            reduceTokenHealth(retrying, TokenEvent.ExpiredAndFailing(at(3_605), RefreshFailureKind.SERVER)),
        )
        assertEquals(
            TokenHealth.Expired(at(3_605), RefreshFailureKind.NETWORK, expiry),
            reduceTokenHealth(ok, TokenEvent.ExpiredAndFailing(at(3_605), RefreshFailureKind.NETWORK)),
        )
        assertEquals(
            "expired session at start-up",
            TokenHealth.Expired(at(5), RefreshFailureKind.NETWORK, null),
            reduceTokenHealth(TokenHealth.Initializing, TokenEvent.ExpiredAndFailing(at(5), RefreshFailureKind.NETWORK)),
        )
    }

    @Test
    fun `failures without a session are ignored`() {
        val failed = TokenEvent.RefreshFailed(at(1), RefreshFailureKind.NETWORK)
        assertEquals(TokenHealth.Initializing, reduceTokenHealth(TokenHealth.Initializing, failed))
        assertEquals(TokenHealth.SignedOut, reduceTokenHealth(TokenHealth.SignedOut, failed))
    }

    @Test
    fun `a refreshed session clears retrying and expired`() {
        val newExpiry = at(7_200)
        val retrying = TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry)
        assertEquals(TokenHealth.Ok(newExpiry), reduceTokenHealth(retrying, TokenEvent.SessionActive(newExpiry)))
        val expired = TokenHealth.Expired(at(100), RefreshFailureKind.SERVER, expiry)
        assertEquals(TokenHealth.Ok(newExpiry), reduceTokenHealth(expired, TokenEvent.SessionActive(newExpiry)))
        val expiredUnknown = TokenHealth.Expired(at(100), RefreshFailureKind.SERVER, null)
        assertEquals(TokenHealth.Ok(newExpiry), reduceTokenHealth(expiredUnknown, TokenEvent.SessionActive(newExpiry)))
    }

    @Test
    fun `the old session emitted again does not clear a failure`() {
        val retrying = TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry)
        assertEquals(retrying, reduceTokenHealth(retrying, TokenEvent.SessionActive(expiry)))
        val expired = TokenHealth.Expired(at(100), RefreshFailureKind.NETWORK, expiry)
        assertEquals(expired, reduceTokenHealth(expired, TokenEvent.SessionActive(expiry)))
    }

    @Test
    fun `session statuses map to events by expiry only`() {
        val session = UserSession(
            accessToken = "eyJsecret",
            refreshToken = "refresh-secret",
            expiresIn = 3_600,
            tokenType = "bearer",
            expiresAt = kotlin.time.Instant.fromEpochSeconds(expiry.epochSecond),
        )
        assertEquals(TokenEvent.SessionActive(expiry), tokenEventFor(SessionStatus.Authenticated(session, SessionSource.Refresh(session)), at(1)))
        assertEquals(TokenEvent.Loading, tokenEventFor(SessionStatus.Initializing, at(1)))
        assertEquals(TokenEvent.NoSession, tokenEventFor(SessionStatus.NotAuthenticated(isSignOut = true), at(1)))
        val failure = SessionStatus.RefreshFailure(RefreshFailureCause.NetworkError(IOException("offline")))
        assertEquals(TokenEvent.ExpiredAndFailing(at(1), RefreshFailureKind.NETWORK), tokenEventFor(failure, at(1)))
    }

    @Test
    fun `the first change into a bad state is logged as a warning, recovery as info`() {
        val retrying = TokenHealth.Retrying(at(100), RefreshFailureKind.NETWORK, expiry)
        val expired = TokenHealth.Expired(at(100), RefreshFailureKind.NETWORK, expiry)
        assertEquals(
            AuthLogLine(true, "Token health: refresh failing since 12:01:40 (network), token valid until 13:00:00; retrying"),
            tokenHealthChangeLog(ok, retrying, zone),
        )
        assertNull("no repeat", tokenHealthChangeLog(retrying, retrying.copy(cause = RefreshFailureKind.SERVER), zone))
        assertEquals(
            AuthLogLine(true, "Token health: token expired at 13:00:00, refresh failing since 12:01:40 (network); retrying"),
            tokenHealthChangeLog(retrying, expired, zone),
        )
        assertEquals(AuthLogLine(true, "Token health: signed out (no session)"), tokenHealthChangeLog(expired, TokenHealth.SignedOut, zone))
        assertFalse("no session at start-up", tokenHealthChangeLog(TokenHealth.Initializing, TokenHealth.SignedOut, zone)!!.warn)
        assertEquals(
            AuthLogLine(false, "Token health: OK again, valid until 14:00:00"),
            tokenHealthChangeLog(expired, TokenHealth.Ok(at(7_200)), zone),
        )
        assertNull("a normal refresh", tokenHealthChangeLog(ok, TokenHealth.Ok(at(7_200)), zone))
    }

    @Test
    fun `refresh log lines carry times and status codes only`() {
        assertEquals(
            "Session refreshed (watchdog), valid for 3600 s, next refresh ~12:48:00",
            refreshSuccessLog(RefreshReason.WATCHDOG, 3_600, t0, zone),
        )
        assertEquals(
            "Session refresh failed (auto, network: UnknownHostException)",
            refreshFailureLog(RefreshReason.AUTO, RefreshError(RefreshFailureKind.NETWORK), "UnknownHostException"),
        )
        assertEquals(
            "Session refresh failed (on-401, server 503: UnknownRestException)",
            refreshFailureLog(RefreshReason.ON_401, RefreshError(RefreshFailureKind.SERVER, 503), "UnknownRestException"),
        )
    }

    @Test
    fun `the watchdog refreshes with less than the margin left, by the wall clock`() {
        val margin = Duration.ofMinutes(5)
        assertFalse(tokenNeedsRefresh(null, t0, margin))
        assertFalse(tokenNeedsRefresh(t0.plusSeconds(301), t0, margin))
        assertFalse("exactly 5 min left", tokenNeedsRefresh(t0.plusSeconds(300), t0, margin))
        assertTrue(tokenNeedsRefresh(t0.plusSeconds(299), t0, margin))
        assertTrue("already expired", tokenNeedsRefresh(t0.minusSeconds(60), t0, margin))
    }
}
