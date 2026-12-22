package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.UplinkState

/** What [SessionRenewal] is doing, for the developer Stream test screen only (SWIRL-140). */
enum class RenewalState(val label: String) {
    /** No stream session to renew. */
    IDLE("idle"),

    /** Waiting for the next renewal (or the backoff after a failure). */
    SCHEDULED("scheduled"),

    /** Due, but the sender is not connected (or recovery is replacing the session). */
    WAITING("due, waiting for a connected sender"),

    /** A renew request is in flight. */
    IN_FLIGHT("renewing"),

    /** The last request failed as not signed in; paused until the account token is fresh again. */
    LOGIN_PAUSED("paused: login expired"),

    /** The rest-api said the session is gone (404): no more renewals for it. */
    STOPPED("stopped: session gone"),
}

/**
 * When a running stream renews its session in place (SWIRL-140, §6 "Session renewal"): a
 * session expires a lifetime (24 h by default) after it was created or last renewed, and
 * `POST /api/live/sessions/:id/renew` moves the expiry to now + the lifetime. Id, secret, sender
 * and keys stay the same; the ingest picks the new expiry up at its re-check. The fake phone
 * implements the same policy (`sender::Renewal`).
 *
 * - **When:** the latest answer (create or renew) gave `expires_in` = E at monotonic time t; the
 *   renewal is due at t + E − min([MAX_LEAD_MS], E/2), so 1 h before the end with 24 h.
 * - **Only while connected:** the sender is [UplinkState.CONNECTED] (an authentic answer within
 *   the last 3 s) and recovery is not replacing the session ([onReplacing]). A session the
 *   ingest no longer answers is never renewed (§4.3 relies on that); a due renewal waits until
 *   the sender is connected again.
 * - At most one request in flight; one older than [TIMEOUT_MS] counts as failed in [poll] (the
 *   caller also bounds the call itself). Failures back off 5, 10, 20, 40, then 60 s; a 429 waits
 *   out a longer Retry-After. Success resets the backoff and schedules from the new `expires_in`.
 * - **404** ([onGone]): no more renewals for this session; recovery takes over when the ingest
 *   ends it.
 * - **401** ([onNotSignedIn]): paused until the token health is Ok with a different value than at
 *   the failure (a refresh or a new sign-in), as in [SessionRecovery]; it also counts toward the
 *   backoff. 401s are never repeated (the rest-api blocks an IP after repeated 401s).
 * - [start] begins a new stream (counters reset); [switchTo] moves to the session a recovery
 *   switch made (counters kept, schedule from the new session's `expires_in`).
 *
 * Every request gets a [Request] token; an outcome for any other request than the one in flight
 * (a stale answer after a timeout or a switch) is ignored.
 *
 * Pure and single-threaded: the caller feeds the inputs and the time (milliseconds of one
 * monotonic clock) and calls [poll].
 */
class SessionRenewal(
    private val timeoutMs: Long = TIMEOUT_MS,
    private val backoffInitialMs: Long = BACKOFF_INITIAL_MS,
    private val backoffMaxMs: Long = BACKOFF_MAX_MS,
    private val maxLeadMs: Long = MAX_LEAD_MS,
) {
    /** One renew request for [sessionId]; hand it back with its outcome. */
    data class Request(val seq: Long, val sessionId: String)

    private var sessionId: String? = null
    private var dueAtMs = 0L
    private var notBeforeMs = 0L

    /** Attempts since the last success (or since the session started). */
    private var attempts = 0

    /** The session is gone (404): no more requests for it. */
    private var stopped = false
    private var inFlight: Request? = null
    private var inFlightSinceMs = 0L
    private var seq = 0L
    private var uplinkState = UplinkState.IDLE
    private var replacing = false
    private var tokenHealth: TokenHealth = TokenHealth.Initializing

    /** Token health when a request failed as not signed in; null while not paused for that. */
    private var loginPausedAt: TokenHealth? = null

    /** Successful renewals in this stream. */
    var renewals = 0
        private set

    /** Renew requests that failed in this stream (any kind, timeouts included). */
    var renewFailures = 0
        private set

    /** A new stream on [sessionId], whose create answer came at [answeredAtMs] with [expiresInS]. */
    fun start(answeredAtMs: Long, sessionId: String, expiresInS: Long) {
        renewals = 0
        renewFailures = 0
        uplinkState = UplinkState.STARTING
        replacing = false
        switchTo(answeredAtMs, sessionId, expiresInS)
    }

    /**
     * A recovery switch moved the stream to [sessionId] (create answer at [answeredAtMs] with
     * [expiresInS]). Counters are kept; everything about the old session is dropped, including a
     * request in flight (its outcome will be ignored).
     */
    fun switchTo(answeredAtMs: Long, sessionId: String, expiresInS: Long) {
        this.sessionId = sessionId
        inFlight = null
        stopped = false
        attempts = 0
        notBeforeMs = 0
        loginPausedAt = null
        uplinkState = UplinkState.STARTING
        schedule(answeredAtMs, expiresInS)
    }

    /** No stream any more: nothing to renew until the next [start]. */
    fun clear() {
        sessionId = null
        inFlight = null
        stopped = false
        loginPausedAt = null
    }

    /** The current sender's state; only [UplinkState.CONNECTED] allows a request. */
    fun onUplink(state: UplinkState) {
        uplinkState = state
    }

    /** True while recovery's switch to a new session runs: no renewal of the old one. */
    fun onReplacing(replacing: Boolean) {
        this.replacing = replacing
    }

    fun onTokenHealth(health: TokenHealth) {
        tokenHealth = health
        val paused = loginPausedAt ?: return
        if (health is TokenHealth.Ok && health != paused) loginPausedAt = null
    }

    private val connected: Boolean get() = uplinkState == UplinkState.CONNECTED && !replacing

    /**
     * The request to make now, or null. The returned request is in flight until one of the
     * outcomes is reported for it (or [timeoutMs] passes, which counts as a failure).
     */
    fun poll(nowMs: Long): Request? {
        val id = sessionId ?: return null
        inFlight?.let { req ->
            if (nowMs - inFlightSinceMs < timeoutMs) return null
            onFailed(req, nowMs)
        }
        if (stopped || loginPausedAt != null || !connected) return null
        if (nowMs < dueAtMs || nowMs < notBeforeMs) return null
        val req = Request(++seq, id)
        inFlight = req
        inFlightSinceMs = nowMs
        attempts++
        return req
    }

    /** [request] renewed the session at [nowMs]; the new expiry is [expiresInS] from now. */
    fun onRenewed(request: Request, nowMs: Long, expiresInS: Long) {
        if (!finish(request)) return
        renewals++
        attempts = 0
        notBeforeMs = 0
        schedule(nowMs, expiresInS)
    }

    /** [request] failed at [nowMs] (network, 5xx, timeout, malformed answer, 429 with [retryAfterMs]). */
    fun onFailed(request: Request, nowMs: Long, retryAfterMs: Long = 0) {
        if (!finish(request)) return
        renewFailures++
        notBeforeMs = nowMs + maxOf(backoffMs(attempts), retryAfterMs)
    }

    /** [request] got a 404: the session cannot be renewed any more. */
    fun onGone(request: Request) {
        if (!finish(request)) return
        renewFailures++
        stopped = true
    }

    /** [request] failed as not signed in at [nowMs] (401 after the refresh-and-retry, or no token). */
    fun onNotSignedIn(request: Request, nowMs: Long) {
        if (!finish(request)) return
        renewFailures++
        notBeforeMs = nowMs + backoffMs(attempts)
        loginPausedAt = tokenHealth
    }

    private fun finish(request: Request): Boolean {
        if (inFlight != request) return false
        inFlight = null
        return true
    }

    private fun schedule(answeredAtMs: Long, expiresInS: Long) {
        val lifetimeMs = maxOf(0L, expiresInS) * 1_000
        dueAtMs = answeredAtMs + lifetimeMs - minOf(maxLeadMs, lifetimeMs / 2)
    }

    /** Wait after the [attempt]-th failed attempt since the last success. */
    fun backoffMs(attempt: Int): Long {
        if (attempt <= 0) return 0
        var ms = backoffInitialMs
        repeat(attempt - 1) { ms = minOf(ms * 2, backoffMaxMs) }
        return minOf(ms, backoffMaxMs)
    }

    /**
     * When the next request may go out (if the sender is connected then), on the caller's clock;
     * null when none is planned (no session, gone, in flight, or paused for the login).
     */
    val nextAttemptAtMs: Long?
        get() = if (sessionId == null || stopped || inFlight != null || loginPausedAt != null) null else maxOf(dueAtMs, notBeforeMs)

    fun state(nowMs: Long): RenewalState = when {
        sessionId == null -> RenewalState.IDLE
        stopped -> RenewalState.STOPPED
        inFlight != null -> RenewalState.IN_FLIGHT
        loginPausedAt != null -> RenewalState.LOGIN_PAUSED
        nowMs >= maxOf(dueAtMs, notBeforeMs) && !connected -> RenewalState.WAITING
        else -> RenewalState.SCHEDULED
    }

    companion object {
        /** Renew at most this long before the end (1 h); shorter lifetimes renew at half. */
        const val MAX_LEAD_MS = 3_600_000L
        const val TIMEOUT_MS = 10_000L
        const val BACKOFF_INITIAL_MS = 5_000L
        const val BACKOFF_MAX_MS = 60_000L
    }
}
