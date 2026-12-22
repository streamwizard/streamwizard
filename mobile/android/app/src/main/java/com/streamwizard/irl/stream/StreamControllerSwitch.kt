package com.streamwizard.irl.stream

import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.LinkEndpoints
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.stream.StreamController.Stream
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// Session recovery of [StreamController] (SWIRL-132): the recovery tick and the switch to a new session.

/**
 * Recovery tick (main thread, every [StreamController.REFRESH_MS] while streaming): feeds [recovery] and starts
 * [switchSession] when it says so.
 */
internal fun StreamController.recoveryTick(current: Stream) {
    val nowMs = clockUs() / 1_000
    recovery.onUplink(current.uplink.status.value.state, nowMs)
    recovery.onNetwork(network.status.value)
    recovery.onLinksAlive(current.uplink.linkStats.value.count { it.alive })
    links?.onLinkStats(current.uplink.linkStats.value)
    recovery.onTokenHealth(tokenHealth.value)
    if (switchJob?.isActive != true && recovery.poll(nowMs)) {
        log("session ${current.session.sessionId}: no answer from the ingest, requesting a new session")
        switchingFrom = current
        switchJob = scope.launch { switchSession(current) }
    }
}

/**
 * Moves the running stream from [old] to a new session (SWIRL-132). Camera, microphone and
 * encoders keep running; between the old sink's removal and the new one's start, frames go
 * to no sender (dropped, not queued). The old session's secret was consumed by its sender and
 * is never used again; creating the new session revoked the old one on the server, so it is
 * not ended separately. Main thread, never cancelled ([stop] waits or lets it clean up).
 */
internal suspend fun StreamController.switchSession(old: Stream) {
    // The old session's key, region, delay and auto-grow max, not the saved choices: a choice changed while live applies from the next stream.
    val result = api.createSession(old.session.keyId, old.session.region, old.session.latencyMs, old.session.latencyMaxMs)
    if (result !is LiveSessionResult.Success) {
        if (stream !== old) return
        val why = describeSessionResult(result)
        val retryAfterMs = (result as? LiveSessionResult.RateLimited)?.retryAfterSeconds?.let { it * 1_000L } ?: 0
        // Failure: network error, timeout, 5xx or bad body; the server may have created a session and revoked ours.
        recoveryFailed(why, retryAfterMs, loginExpired = result == LiveSessionResult.NotSignedIn, unknown = result == LiveSessionResult.Failure)
        return
    }
    val s = result.session
    if (s.keyId == null) s.keyId = old.session.keyId
    val answer = answerFor(s)
    if (stream !== old) {
        abandon(s)
        return
    }
    val endpoints = LinkEndpoints(old.endpointOverride ?: s.ingest.first(), old.cellularOverride)
    val endpoint = endpoints.default
    val firstLink = links?.awaitFirstLink(endpoints)
    val uplink = newUplink(pipeline)
    val sink = ProtocolSink(uplink, clockUs = clockUs)
    val next = Stream(s, uplink, sink, old.endpointOverride, answer, old.cellularOverride)
    // Old sender off first; its last frames go nowhere useful anyway.
    links?.detach(old.uplink)
    withContext(controlDispatcher) {
        pipeline.removeSink(old.sink)
        old.sink.stop()
        // No session end: the new session takes the output over (SWIRL-137).
        old.uplink.close(sendEnd = false)
    }
    logSummary("left", old)
    old.session.wipe()
    if (stream !== old) {
        abandon(s)
        return
    }
    stream = next
    switchingFrom = null
    // The old session's renewal is moot (its secret is gone, the new create revoked it).
    renewJob?.cancel()
    renewJob = null
    renewal.switchTo(answer.atMs, s.sessionId, answer.expiresInS)
    // Before its first frame; later changes reach it through `stream` (main thread).
    sink.setVideoActive(videoLaneActive)
    log("session ${old.session.sessionId} -> ${s.sessionId}: sending to ${endpoint.logText()}, ${s.latencyText()}")
    _state.update {
        it.copy(
            session = s.info(), target = endpoint, uplink = uplink.status.value, senderStats = null, sink = null,
            // The live view counts lost frames for the whole stream, not per session.
            framesLostBefore = it.framesLostBefore +
                (old.uplink.stats.value?.lostFrames(firstSender = !it.senderSwitched) ?: 0),
            senderSwitched = true,
        )
    }
    // The encoder keeps its bitrate across the switch; the new sender starts from it.
    val maxKbps = _state.value.videoMaxKbps
    uplink.setStreamerMax(maxKbps)
    val startKbps = pipeline.videoBitrateBps?.let { it / 1_000 } ?: BitrateLimits.startKbps(maxKbps)
    val started = uplink.start(s, endpoint, startKbps, firstLink)
    if (stream !== next) return // stopped: stop() tears next down and ends its session
    if (!started) {
        // The secret is spent: the next attempt needs yet another session.
        recoveryFailed(uplink.status.value.error ?: "sender did not start", 0, loginExpired = false, unknown = false)
        return
    }
    privacyUplinkStarted(uplink)
    netTestUplinkStarted(uplink)
    firstLink?.let { links?.attach(uplink, it, endpoints) }
    withContext(controlDispatcher) {
        pipeline.addSink(sink)
        sink.setAudioActive(pipeline.isAudioActive)
        sink.startTicker()
        // The new session's ingest needs a keyframe first. If it comes before the ingest
        // answers it is dropped, and the sender asks again once connected.
        pipeline.requestKeyframe()
    }
    if (stream !== next) return
    recovery.onSwitched(clockUs() / 1_000)
    publishRecovery()
}

internal fun StreamController.recoveryFailed(why: String, retryAfterMs: Long, loginExpired: Boolean, unknown: Boolean) {
    val nowMs = clockUs() / 1_000
    switchingFrom = null
    recovery.onRequestFailed(nowMs, retryAfterMs, loginExpired, unknown)
    log("new session failed: $why")
    _state.update { it.copy(recoveryMessage = why) }
    publishRecovery()
}

/** A session the stream will never use (stopped meanwhile). */
internal fun StreamController.abandon(s: LiveSession) {
    s.wipe()
    scope.launch { endSessionWithRetry(s.sessionId, api::endSession, endAttempts, endRetryDelayMs, log) }
}

internal fun StreamController.publishRecovery() {
    if (_state.value.phase != StreamPhase.STREAMING) return
    val nowMs = clockUs() / 1_000
    _state.update {
        it.copy(
            recovery = recovery.state(nowMs),
            sessionSwitches = recovery.switches,
            sessionRequestsFailed = recovery.failures,
        )
    }
}
