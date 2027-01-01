package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.UplinkState

/** What the stream status shows while [SessionRecovery] is at work (SWIRL-132). */
enum class RecoveryState(val label: String?) {
    /** Nothing to recover: the sender's own state is shown. */
    NONE(null),

    /** The ingest is silent and the network is not usable (or not yet for [SessionRecovery.NETWORK_STABLE_MS]). */
    WAITING_FOR_NETWORK("waiting for network"),

    /** A new session is being requested, or the new one has not answered yet. */
    NEW_SESSION("reconnecting: new session"),

    /** The request failed as not signed in; paused until the account token is fresh again. */
    LOGIN_EXPIRED("reconnect paused: login expired"),

    /** Another phone went live with the same ingest key (SW-882); this one waits for the person. */
    LIVE_ELSEWHERE("live on another phone"),
}

/**
 * When a running stream must get a new session (SWIRL-132): the ingest refuses a session whose
 * keys it lost (SWIRL-128) or that was created before it started, and a refused session gets no
 * answer at all, so the sender would stay disconnected for ever. The ingest's fake phone
 * implements the same policy.
 *
 * Request a new session when both hold:
 * - **no authentic answer:** the sender failed; or it is disconnected (it says so after 3 s
 *   without an authentic datagram) and [NO_ANSWER_AFTER_CONNECTED_MS] (7 s) have passed since
 *   this session's last connected report, about 10 s after the last answer (at once if it never
 *   connected); or it is still connecting [NO_ANSWER_MS] after it started (a session that was
 *   never answered, for example one created while the ingest was down). This grace of 10 s of
 *   silence covers a cellular stall that Android does not
 *   see (the network stays usable and unchanged while no data moves, field test,
 *   SWIRL-496): the ingest keeps the session through it, a new session would throw that away;
 * - **the network has been usable for [NETWORK_STABLE_MS]** without a change ([NetworkStatus]).
 *   A plain outage never causes a switch: when the network returns, the old session normally
 *   answers within about a second.
 *
 * Once requested, the stream commits to it (creating a session revokes the old one on the
 * server), whatever the old sender does meanwhile. A request without a definite answer
 * (`unknown` in [onRequestFailed]: network error, timeout, 5xx, bad body; the server may have
 * created a session and revoked ours) keeps the stream committed until [onSwitched]: the next
 * request goes out after the backoff even if the old sender is connected again (shown as
 * [RecoveryState.NONE] meanwhile). At most one request is in flight. After each attempt that
 * did not lead to an answering session (request failed, or the new session stays silent too),
 * the next one waits [backoffMs]: 3 s, 6 s, 12 s, … at most 30 s (or a longer Retry-After).
 * A network that becomes usable again or changes clears that wait (not the count), at most once
 * per attempt that waited its full backoff, so a flapping network does not bypass it; a
 * Retry-After is never cleared that way. The count
 * restarts once a sender is connected (not while committed). A request that failed as not
 * signed in pauses recovery ([RecoveryState.LOGIN_EXPIRED]) until the token health is Ok with a
 * different value than at the failure, i.e. after a successful refresh or a new sign-in
 * (SWIRL-94's refresh logic does that; repeating 401s would get the IP blocked).
 *
 * A request refused because another phone is live with the key (SW-882) ends recovery
 * ([RecoveryState.LIVE_ELSEWHERE]): asking on would take the stream from that phone, which would
 * then take it back, and so on. Only a person takes it back ([takeOver]), and that counts for one
 * request: a retry after a lost answer is the app asking by itself again, so it can't take the
 * stream from a phone that went live in the meantime.
 *
 * Pure and single-threaded: the caller feeds the inputs and the time (milliseconds of one
 * monotonic clock; [NetworkStatus.sinceUs] is converted) and calls [poll].
 */
class SessionRecovery(
    private val noAnswerMs: Long = NO_ANSWER_MS,
    private val noAnswerAfterConnectedMs: Long = NO_ANSWER_AFTER_CONNECTED_MS,
    private val networkStableMs: Long = NETWORK_STABLE_MS,
    private val backoffInitialMs: Long = BACKOFF_INITIAL_MS,
    private val backoffMaxMs: Long = BACKOFF_MAX_MS,
) {
    private var uplinkState = UplinkState.IDLE
    private var uplinkSinceMs = 0L

    /** Last connected report of the current session's sender; null while it never connected. */
    private var connectedAtMs: Long? = null
    private var network = NetworkStatus(usable = false, sinceUs = 0)
    private var tokenHealth: TokenHealth = TokenHealth.Initializing
    private var linksAlive = 0

    private var inFlight = false

    /** From the first request until a sender is connected again. */
    private var recovering = false

    /** Attempts since a sender was last connected. */
    private var attempts = 0
    private var notBeforeMs = 0L

    /** A Retry-After (429): no request before it; the network never clears it. */
    private var retryAfterUntilMs = 0L

    /** The next network return or change may clear [notBeforeMs]. */
    private var clearArmed = false

    /** The wait was cleared by the network: the attempt it allows arms no other clear. */
    private var earlyAttempt = false

    /** A request ended without a definite answer: request again even if the old sender connects. */
    private var committed = false

    /** Another phone has the stream: no requests until [takeOver] or a new stream. */
    private var elsewhere = false

    /** A person wants the stream on this phone: the next request may end the other phone's. */
    var takingOver = false
        private set

    /** Token health when a request failed as not signed in; null while not paused for that. */
    private var loginPausedAt: TokenHealth? = null

    /** New sessions the stream switched to. */
    var switches = 0
        private set

    /** Requests that failed (no session, or its sender did not start). */
    var failures = 0
        private set

    /** A new stream (or its sender) started at [nowMs]: forget everything else. */
    fun reset(nowMs: Long) {
        uplinkState = UplinkState.STARTING
        uplinkSinceMs = nowMs
        connectedAtMs = null
        linksAlive = 0
        inFlight = false
        committed = false
        elsewhere = false
        takingOver = false
        recovering = false
        attempts = 0
        notBeforeMs = 0
        retryAfterUntilMs = 0
        clearArmed = false
        earlyAttempt = false
        loginPausedAt = null
        switches = 0
        failures = 0
    }

    /**
     * The current sender's state at [nowMs]. A connected sender ends recovery (and a login pause),
     * unless a request is in flight or one ended without a definite answer: then the stream is
     * committed to a new session, or another phone has the stream (our session is revoked, the
     * ingest just has not noticed yet).
     */
    fun onUplink(state: UplinkState, nowMs: Long) {
        uplinkState = state
        if (state != UplinkState.CONNECTED) return
        connectedAtMs = nowMs
        if (!inFlight && !committed && !elsewhere && !takingOver) {
            recovering = false
            attempts = 0
            notBeforeMs = 0
            earlyAttempt = false
            loginPausedAt = null
        }
    }

    /**
     * A network that becomes usable again or changes clears the backoff wait (not the count), once
     * per attempt that waited its full backoff.
     */
    fun onNetwork(status: NetworkStatus) {
        if (status.usable && status != network && clearArmed) {
            clearArmed = false
            earlyAttempt = true
            notBeforeMs = 0
        }
        network = status
    }

    /**
     * How many of the sender's links are alive (SWIRL-35: a probe round trip over the link within
     * its timeout). With several links the sender's state already covers them all (connected while
     * any link gets answers), so a lost Wi-Fi with live cellular never looks like a lost answer;
     * this makes it explicit: while a link is alive the answer is not lost, even if the default
     * network just changed. A failed sender still counts as lost (e.g. counter exhausted).
     */
    fun onLinksAlive(count: Int) {
        linksAlive = count
    }

    fun onTokenHealth(health: TokenHealth) {
        tokenHealth = health
        val paused = loginPausedAt ?: return
        if (health is TokenHealth.Ok && health != paused) loginPausedAt = null
    }

    /**
     * Whether the ingest has given no authentic answer for [noAnswerMs], and for [afterConnectedMs]
     * since the session's last connected report (the stall grace; 0 for the status shown).
     */
    fun answerLost(nowMs: Long, afterConnectedMs: Long = noAnswerAfterConnectedMs): Boolean = when (uplinkState) {
        UplinkState.CONNECTED -> false
        UplinkState.FAILED, UplinkState.STOPPED -> true
        UplinkState.DISCONNECTED -> linksAlive == 0 && connectedAtMs.let { it == null || nowMs - it >= afterConnectedMs }
        UplinkState.IDLE, UplinkState.STARTING, UplinkState.CONNECTING -> linksAlive == 0 && nowMs - uplinkSinceMs >= noAnswerMs
    }

    /** Whether a network has been usable, without a change, for [networkStableMs]. */
    fun networkStable(nowMs: Long): Boolean = network.usable && nowMs - network.sinceUs / 1_000 >= networkStableMs

    /** The person chose to stream on this phone: ask once more, as soon as the network allows it. */
    fun takeOver() {
        if (!elsewhere) return
        elsewhere = false
        takingOver = true
        recovering = true
        attempts = 0
        notBeforeMs = 0
    }

    /**
     * True when a new session must be requested now; the request is then in flight (the caller
     * must report [onSwitched] or [onRequestFailed]). False while one is in flight.
     */
    fun poll(nowMs: Long): Boolean {
        if (inFlight || elsewhere || loginPausedAt != null || nowMs < notBeforeMs || nowMs < retryAfterUntilMs) return false
        if (!(committed || takingOver || answerLost(nowMs)) || !networkStable(nowMs)) return false
        inFlight = true
        recovering = true
        attempts++
        return true
    }

    /** The stream runs on the new session's sender since [nowMs]. */
    fun onSwitched(nowMs: Long) {
        check(inFlight) { "onSwitched without a request" }
        inFlight = false
        committed = false
        takingOver = false
        switches++
        uplinkState = UplinkState.STARTING
        uplinkSinceMs = nowMs
        connectedAtMs = null
        linksAlive = 0
        notBeforeMs = nowMs + backoffMs(attempts)
        attemptEnded()
    }

    /**
     * The request failed at [nowMs]: no session ([loginExpired] when not signed in, [retryAfterMs]
     * from a 429, [unknown] without a definite answer: the server may have created a session and
     * revoked ours, so the stream stays committed; [liveElsewhere]: another phone has the stream),
     * or the new session's sender did not start.
     */
    fun onRequestFailed(
        nowMs: Long,
        retryAfterMs: Long = 0,
        loginExpired: Boolean = false,
        unknown: Boolean = false,
        liveElsewhere: Boolean = false,
    ) {
        check(inFlight) { "onRequestFailed without a request" }
        inFlight = false
        failures++
        notBeforeMs = nowMs + backoffMs(attempts)
        retryAfterUntilMs = nowMs + retryAfterMs
        if (loginExpired) loginPausedAt = tokenHealth
        takingOver = false
        if (unknown) committed = true
        if (liveElsewhere) {
            elsewhere = true
            committed = false
        }
        attemptEnded()
    }

    /** An early attempt (its wait cleared by the network) arms no clear. */
    private fun attemptEnded() {
        clearArmed = !earlyAttempt
        earlyAttempt = false
    }

    /** Wait after the [attempt]-th attempt since the last connected sender. */
    fun backoffMs(attempt: Int): Long {
        if (attempt <= 0) return 0
        var ms = backoffInitialMs
        repeat(attempt - 1) { ms = minOf(ms * 2, backoffMaxMs) }
        return minOf(ms, backoffMaxMs)
    }

    /** Never [RecoveryState.NONE] between a request and a connected sender. */
    fun state(nowMs: Long): RecoveryState = when {
        loginPausedAt != null -> RecoveryState.LOGIN_EXPIRED
        elsewhere -> RecoveryState.LIVE_ELSEWHERE
        // Committed, but the stream is flowing: the next request goes out without alarming the streamer.
        committed && uplinkState == UplinkState.CONNECTED -> RecoveryState.NONE
        inFlight -> RecoveryState.NEW_SESSION
        (recovering || answerLost(nowMs, afterConnectedMs = 0)) && !networkStable(nowMs) -> RecoveryState.WAITING_FOR_NETWORK
        recovering -> RecoveryState.NEW_SESSION
        else -> RecoveryState.NONE
    }

    companion object {
        const val NO_ANSWER_MS = 3_000L
        /** 7 s after the last connected report: about 10 s of silence, the sender's 3 s idle timeout comes first. */
        const val NO_ANSWER_AFTER_CONNECTED_MS = 7_000L
        const val NETWORK_STABLE_MS = 3_000L
        const val BACKOFF_INITIAL_MS = 3_000L
        const val BACKOFF_MAX_MS = 30_000L
    }
}
