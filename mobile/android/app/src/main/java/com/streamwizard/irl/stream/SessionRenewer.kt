package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.RenewSessionResult
import com.streamwizard.irl.net.UplinkState
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Renews the running stream's session in place (SWIRL-140). [SessionRenewal] decides on every
 * [tick] whether a renewal is due; this makes the request ([LiveSessionClient.renewSession], at
 * most [SessionRenewal.TIMEOUT_MS]) and publishes how it went. A renewal only moves the session's
 * expiry: the sender, its keys and the pipeline are not touched (§6). Only the developer Stream
 * test screen shows it. Main thread.
 */
internal class SessionRenewer(private val api: LiveSessionClient, private val context: StreamContext) {
    private val policy = SessionRenewal()

    /** The running stream's session; null without a stream. */
    private var session: LiveSession? by context.mainThread.field(null)

    /** The renew request in flight, if any. */
    private var job: Job? by context.mainThread.field(null)

    /** A stream starts on [session], whose create answer was [answer]. */
    fun start(session: LiveSession, answer: SessionAnswer) {
        this.session = session
        policy.start(answer.atMs, session.sessionId, answer.expiresInS)
    }

    /** The stream moved to [session]. The old one's renewal is moot: its secret is gone, the new create revoked it. */
    fun switchTo(session: LiveSession, answer: SessionAnswer) {
        this.session = session
        cancel()
        policy.switchTo(answer.atMs, session.sessionId, answer.expiresInS)
    }

    /** The stream stops: its session is about to be ended (or revoked). */
    fun stop() {
        session = null
        cancel()
        policy.clear()
    }

    /** Every [StreamController.REFRESH_MS] while streaming. [switching]: the stream is moving to a new session. */
    fun tick(uplink: UplinkState, switching: Boolean, tokenHealth: TokenHealth) {
        val session = session ?: return
        policy.onUplink(uplink)
        policy.onReplacing(switching)
        policy.onTokenHealth(tokenHealth)
        policy.poll(context.nowMs)?.let { request ->
            // A request the policy timed out is over for good; its answer would be ignored anyway.
            cancel()
            job = context.scope.launch { renew(session, request) }
        }
        publish()
    }

    private fun cancel() {
        job?.cancel()
        job = null
    }

    private suspend fun renew(session: LiveSession, request: SessionRenewal.Request) {
        val result = withTimeoutOrNull(SessionRenewal.TIMEOUT_MS) { api.renewSession(request.sessionId) }
        if (this.session !== session) return
        val nowMs = context.nowMs
        var failure: String? = null
        when (result) {
            is RenewSessionResult.Renewed -> {
                policy.onRenewed(request, nowMs, result.expiresInS)
                session.expiresAt = result.expiresAt
                context.state.update { st ->
                    st.copy(session = st.session?.let { if (it.sessionId == request.sessionId) it.copy(expiresAt = result.expiresAt) else it })
                }
                context.log("session ${request.sessionId} renewed, expires_at ${result.expiresAt}")
            }
            RenewSessionResult.Gone -> {
                policy.onGone(request)
                failure = "session gone (404), not renewed again"
            }
            is RenewSessionResult.NotSignedIn -> {
                policy.onNotSignedIn(request, nowMs)
                failure = "not signed in (${result.status?.let { "HTTP $it" } ?: "no access token"}), paused until the login is refreshed"
            }
            is RenewSessionResult.Failed -> {
                policy.onFailed(request, nowMs, (result.retryAfterSeconds ?: 0) * 1_000L)
                failure = when {
                    result.status == 429 -> "rate limited" + (result.retryAfterSeconds?.let { ", retry after $it s" } ?: "")
                    result.status != null -> "HTTP ${result.status}"
                    else -> "network error"
                }
            }
            null -> {
                policy.onFailed(request, nowMs)
                failure = "timed out"
            }
        }
        failure?.let { why ->
            context.log("session ${request.sessionId} renew failed: $why")
            context.state.update { it.copy(renewalMessage = why) }
        }
        publish()
    }

    private fun publish() {
        if (context.state.value.phase != StreamPhase.STREAMING) return
        val nowMs = context.nowMs
        context.state.update {
            it.copy(
                renewal = policy.state(nowMs),
                sessionRenewals = policy.renewals,
                sessionRenewFailures = policy.renewFailures,
                nextRenewalAtUs = policy.nextAttemptAtMs?.let { ms -> ms * 1_000 },
            )
        }
    }
}
