package com.streamwizard.irl.auth

import io.github.jan.supabase.exceptions.RestException
import java.time.Clock
import java.time.Duration
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Who asked for a refresh (for the logs). */
enum class RefreshReason(val label: String) {
    /** supabase-kt's own auto-refresh at 80 % of the token lifetime. */
    AUTO("auto"),

    /** A request got a 401 ([com.streamwizard.irl.net.BearerAuth]). */
    ON_401("on-401"),

    /** The wall-clock watchdog while streaming ([TokenWatchdog]). */
    WATCHDOG("watchdog"),
}

/** A failed refresh call: the kind and, for an HTTP error, the status code. Never the message. */
data class RefreshError(val kind: RefreshFailureKind, val status: Int? = null)

/** Status codes of the refresh endpoint that are retried, like supabase-kt's auto-refresh does (plus 408/429). */
private val RETRIED_STATUSES = setOf(408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 530)

fun refreshErrorForStatus(status: Int): RefreshError =
    RefreshError(if (status in RETRIED_STATUSES || status >= 500) RefreshFailureKind.SERVER else RefreshFailureKind.REJECTED, status)

/** A refresh exception as a [RefreshError]: HTTP errors by status, anything else is the network. */
fun classifyRefreshError(e: Throwable): RefreshError =
    if (e is RestException) refreshErrorForStatus(e.statusCode) else RefreshError(RefreshFailureKind.NETWORK)

/** The current session as [SessionRefresher] needs it (supabase-kt in the app, a fake in tests). */
interface RefreshableSession {
    /** The current access token, or null without a session. */
    fun accessToken(): String?

    /** Wall-clock expiry of the current session, or null without a session. */
    fun expiresAt(): Instant?

    /** Lifetime of the current access token (`expires_in`), or null without a session. */
    fun lifetime(): Duration?

    /** Refreshes the current session (`refreshCurrentSession`); throws on failure. */
    suspend fun refresh()
}

enum class WatchdogResult { NO_SESSION, FRESH, REFRESHED, FAILED, GAVE_UP }

enum class WatchdogAction { NO_SESSION, FRESH, REFRESH, GIVE_UP }

/** Share of the token lifetime the watchdog margin may take (well after supabase-kt's 80 % refresh). */
const val WATCHDOG_MARGIN_SHARE = 0.1

/**
 * The watchdog margin for a token with [lifetime]: [max] (5 min), but at most 10 % of the
 * lifetime, so a short-lived token (e.g. 300 s locally) is not always inside the margin and
 * supabase-kt's own refresh at 80 % stays first. Unknown lifetime: [max].
 */
fun watchdogMargin(lifetime: Duration?, max: Duration): Duration {
    if (lifetime == null || lifetime.isNegative || lifetime.isZero) return max
    val share = Duration.ofMillis((lifetime.toMillis() * WATCHDOG_MARGIN_SHARE).toLong())
    return if (share < max) share else max
}

/**
 * What a watchdog round does with the session that expires at [expiresAt] (null: none):
 * - [rejectedFor] is that session: our refresh was rejected (4xx); stop trying for it.
 * - [retryFor] is that session: our own refresh (on-401 or watchdog) failed with a network or
 *   server error; retry every round until a refresh succeeds or a newer session appears.
 * - otherwise refresh only when less than [watchdogMargin] (5 min, at most 10 % of [lifetime]) is
 *   left by the wall clock.
 */
fun watchdogAction(
    expiresAt: Instant?,
    lifetime: Duration?,
    now: Instant,
    maxMargin: Duration,
    retryFor: Instant?,
    rejectedFor: Instant?,
): WatchdogAction = when {
    expiresAt == null -> WatchdogAction.NO_SESSION
    expiresAt == rejectedFor -> WatchdogAction.GIVE_UP
    expiresAt == retryFor -> WatchdogAction.REFRESH
    tokenNeedsRefresh(expiresAt, now, watchdogMargin(lifetime, maxMargin)) -> WatchdogAction.REFRESH
    else -> WatchdogAction.FRESH
}

/**
 * Our own refresh calls (SWIRL-94): after a 401 and from the watchdog. Both go through one
 * [Mutex] and first check whether another refresh already produced what they need, so
 * concurrent callers send one refresh request. supabase-kt's auto-refresh runs separately.
 *
 * A rejected refresh (4xx) does not clear the session here: supabase-kt's `refreshCurrentSession`
 * leaves it, and its auto-refresh drops it on its next attempt (which is the library's call). The
 * watchdog stops trying for that session; a later session (new expiry) is watched again. After a
 * network or server failure of our own refresh, the watchdog retries every round (not only inside
 * the margin) until a refresh succeeds or a newer session appears ([watchdogAction]).
 */
class SessionRefresher(
    private val session: RefreshableSession,
    private val clock: Clock,
    private val listener: Listener,
    private val maxMargin: Duration = WATCHDOG_MARGIN,
    private val classify: (Throwable) -> RefreshError = ::classifyRefreshError,
) {
    interface Listener {
        /** Right before a refresh call (so the resulting session can be attributed to [reason]). */
        fun onRefreshStarting(reason: RefreshReason)

        /** A refresh call failed at [at]; [cause] is for its class name only. */
        fun onRefreshFailed(reason: RefreshReason, error: RefreshError, cause: Throwable, at: Instant)
    }

    private val mutex = Mutex()

    /** Expiry of a session whose refresh was rejected; the watchdog leaves it alone. Written under [mutex]. */
    @Volatile private var rejectedExpiry: Instant? = null

    /** Expiry of a session whose refresh failed (network/server); the watchdog retries it. Written under [mutex]. */
    @Volatile private var retryExpiry: Instant? = null

    /**
     * After a 401 with [rejectedToken]: a newer token if another refresh already made one, else
     * the token of a successful refresh, else null (no session, or the refresh failed).
     */
    suspend fun refreshAfter401(rejectedToken: String): String? = mutex.withLock {
        val current = session.accessToken() ?: return@withLock null
        if (current != rejectedToken) return@withLock current
        if (refreshLocked(RefreshReason.ON_401)) session.accessToken() else null
    }

    /**
     * Watchdog round ([watchdogAction]): refreshes when the token expires within the margin
     * ([watchdogMargin]) of the wall clock, or every round after our own refresh of this session failed. Does nothing
     * without a session, when another refresh got there first, or after this session's refresh
     * was rejected.
     */
    suspend fun refreshIfExpiringSoon(): WatchdogResult {
        decide(session.expiresAt(), session.lifetime())?.let { return it }
        return mutex.withLock {
            // Again under the lock: another refresh may have made a newer session meanwhile.
            decide(session.expiresAt(), session.lifetime()) ?: if (refreshLocked(RefreshReason.WATCHDOG)) WatchdogResult.REFRESHED else WatchdogResult.FAILED
        }
    }

    /** The result when the round does not refresh, or null when it must. */
    private fun decide(expiresAt: Instant?, lifetime: Duration?): WatchdogResult? =
        when (watchdogAction(expiresAt, lifetime, clock.instant(), maxMargin, retryExpiry, rejectedExpiry)) {
            WatchdogAction.NO_SESSION -> WatchdogResult.NO_SESSION
            WatchdogAction.FRESH -> WatchdogResult.FRESH
            WatchdogAction.GIVE_UP -> WatchdogResult.GAVE_UP
            WatchdogAction.REFRESH -> null
        }

    private suspend fun refreshLocked(reason: RefreshReason): Boolean {
        val expiresAt = session.expiresAt()
        listener.onRefreshStarting(reason)
        return try {
            session.refresh()
            retryExpiry = null
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val error = classify(e)
            if (error.kind == RefreshFailureKind.REJECTED) {
                rejectedExpiry = expiresAt
                retryExpiry = null
            } else {
                retryExpiry = expiresAt
            }
            listener.onRefreshFailed(reason, error, e, clock.instant())
            false
        }
    }

    companion object {
        /** The watchdog refreshes when the token has less than this left (at most 10 % of its lifetime). */
        val WATCHDOG_MARGIN: Duration = Duration.ofMinutes(5)
    }
}
