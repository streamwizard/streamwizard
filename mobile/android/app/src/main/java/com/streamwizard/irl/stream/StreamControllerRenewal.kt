package com.streamwizard.irl.stream

import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.RenewSessionResult
import com.streamwizard.irl.stream.StreamController.Companion.RENEW_TIMEOUT_MS
import com.streamwizard.irl.stream.StreamController.SessionAnswer
import com.streamwizard.irl.stream.StreamController.Stream
import java.time.Duration
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

// Session renewal of [StreamController] (SWIRL-140): the renewal tick, the renew request and its timing.

/**
 * Renewal tick (main thread, every [StreamController.REFRESH_MS] while streaming, after [recoveryTick];
 * SWIRL-140): feeds [renewal] and starts a renew request when it says so.
 */
internal fun StreamController.renewalTick(current: Stream) {
    val nowMs = clockUs() / 1_000
    renewal.onUplink(current.uplink.status.value.state)
    renewal.onReplacing(switchJob?.isActive == true)
    renewal.onTokenHealth(tokenHealth.value)
    val request = renewal.poll(nowMs) ?: return
    // A request the policy timed out is over for good; its answer would be ignored anyway.
    renewJob?.cancel()
    renewJob = scope.launch { renew(current, request) }
}

/**
 * One renew request for [current]'s session. Only the session's expiry changes; the sender,
 * its keys and the pipeline are not touched (§6). Main thread; cancelled by [stop] and by a
 * session switch.
 */
internal suspend fun StreamController.renew(current: Stream, request: SessionRenewal.Request) {
    val result = withTimeoutOrNull(RENEW_TIMEOUT_MS) { api.renewSession(request.sessionId) }
    if (stream !== current) return
    val nowMs = clockUs() / 1_000
    var failure: String? = null
    when (result) {
        is RenewSessionResult.Renewed -> {
            renewal.onRenewed(request, nowMs, result.expiresInS)
            current.session.expiresAt = result.expiresAt
            _state.update { st ->
                st.copy(session = st.session?.let { if (it.sessionId == request.sessionId) it.copy(expiresAt = result.expiresAt) else it })
            }
            log("session ${request.sessionId} renewed, expires_at ${result.expiresAt}")
        }
        RenewSessionResult.Gone -> {
            renewal.onGone(request)
            failure = "session gone (404), not renewed again"
        }
        is RenewSessionResult.NotSignedIn -> {
            renewal.onNotSignedIn(request, nowMs)
            failure = "not signed in (${result.status?.let { "HTTP $it" } ?: "no access token"}), paused until the login is refreshed"
        }
        is RenewSessionResult.Failed -> {
            renewal.onFailed(request, nowMs, (result.retryAfterSeconds ?: 0) * 1_000L)
            failure = when {
                result.status == 429 -> "rate limited" + (result.retryAfterSeconds?.let { ", retry after $it s" } ?: "")
                result.status != null -> "HTTP ${result.status}"
                else -> "network error"
            }
        }
        null -> {
            renewal.onFailed(request, nowMs)
            failure = "timed out"
        }
    }
    failure?.let { why ->
        log("session ${request.sessionId} renew failed: $why")
        _state.update { it.copy(renewalMessage = why) }
    }
    publishRenewal()
}

internal fun StreamController.publishRenewal() {
    if (_state.value.phase != StreamPhase.STREAMING) return
    val nowMs = clockUs() / 1_000
    _state.update {
        it.copy(
            renewal = renewal.state(nowMs),
            sessionRenewals = renewal.renewals,
            sessionRenewFailures = renewal.renewFailures,
            nextRenewalAtUs = renewal.nextAttemptAtMs?.let { ms -> ms * 1_000 },
        )
    }
}

/**
 * The renewal timing of [s]'s create answer, which came now: its `expires_in`, or (from a
 * rest-api older than SWIRL-140) `expires_at` against the wall clock, at least 0.
 */
internal fun StreamController.answerFor(s: LiveSession): SessionAnswer {
    val expiresInS = s.expiresInSeconds ?: maxOf(0L, Duration.between(wallClock(), s.expiresAt).seconds)
    return SessionAnswer(clockUs() / 1_000, expiresInS)
}
