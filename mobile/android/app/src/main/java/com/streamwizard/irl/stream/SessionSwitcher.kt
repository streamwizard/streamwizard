package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.VideoEncoderControl
import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.LinkEndpoints
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Moves the running stream to a new session when the ingest stopped answering for good
 * (SWIRL-132). [SessionRecovery] decides on every [tick] whether that is so; this gets the new
 * session, stops the old sender and starts a new one. Camera, microphone and encoders keep
 * running. Main thread.
 */
internal class SessionSwitcher(
    private val api: LiveSessionClient,
    private val pipeline: StreamingPipeline,
    private val links: LinkManager?,
    private val newUplink: (VideoEncoderControl) -> ProtocolUplink,
    private val controlDispatcher: CoroutineDispatcher,
    private val context: StreamContext,
    private val owner: Owner,
) {
    /** Who has the stream. */
    interface Owner {
        /** The stream now. Another one than a switch started from: that one was stopped meanwhile. */
        val stream: Stream?

        /** [next], whose sender has not started yet, is the stream from now on. */
        fun takeOver(next: Stream)

        /** The sender of the stream that took over has just started. */
        fun onUplinkStarted(uplink: ProtocolUplink)

        /** Ends a session the stream will never use (stopped meanwhile). */
        fun abandon(session: LiveSession)
    }

    private val policy = SessionRecovery()
    private var job: Job? by context.mainThread.field(null)

    /** The stream [job] replaces, until the new one took over. */
    private var replacing: Stream? by context.mainThread.field(null)

    val running: Boolean get() = job?.isActive == true

    /** A new stream started. */
    fun start() = policy.reset(context.nowMs)

    /** Every [StreamController.REFRESH_MS] while [current] streams. */
    fun tick(current: Stream, network: NetworkStatus, tokenHealth: TokenHealth) {
        val nowMs = context.nowMs
        val linkStats = current.uplink.linkStats.value
        policy.onUplink(current.uplink.status.value.state, nowMs)
        policy.onNetwork(network)
        policy.onLinksAlive(linkStats.count { it.alive })
        links?.onLinkStats(linkStats)
        policy.onTokenHealth(tokenHealth)
        if (!running && policy.poll(nowMs)) {
            context.log("session ${current.session.sessionId}: no answer from the ingest, requesting a new session")
            replacing = current
            job = context.scope.launch { switch(current) }
        }
        publish()
    }

    /** The person wants the stream on this phone, not on the other one (SW-882); the next [tick] asks. */
    fun streamHere() {
        policy.takeOver()
        publish()
    }

    /**
     * [current] stops. A switch is not cancelled: after its next step it sees that the stream is
     * gone, and wipes and ends a session it got. Once its new stream took over, that is [current]
     * itself: then its job is returned (it may be in `nativeCreate`), to end the session after it.
     */
    fun stop(current: Stream?): Job? {
        val unfinished = job.takeIf { current != null && current !== replacing }
        job = null
        replacing = null
        return unfinished
    }

    /**
     * Between the old sink's removal and the new one's start, frames go to no sender (dropped,
     * not queued). The old session's secret was consumed by its sender and is never used again;
     * creating the new session revoked the old one on the server, so it is not ended separately.
     */
    private suspend fun switch(old: Stream) {
        // The old session's key, region, delay and auto-grow max, not the saved choices: a choice changed while live applies from the next stream.
        val streamId = old.session.streamId
        val takingOver = policy.takingOver
        val result = api.createSession(
            old.session.keyId, old.session.region, old.session.latencyMs, old.session.latencyMaxMs,
            streamId, recovering = streamId != null && !takingOver,
        )
        if (result !is LiveSessionResult.Success) {
            if (owner.stream !== old) return
            val why = describeSessionResult(result)
            val retryAfterMs = (result as? LiveSessionResult.RateLimited)?.retryAfterSeconds?.let { it * 1_000L } ?: 0
            // Failure: network error, timeout, 5xx or bad body; the server may have created a session and revoked ours.
            val unknown = result == LiveSessionResult.Failure
            // A refused take-over changed nothing on the server: the other phone still has the stream, and the button comes back.
            val elsewhere = result == LiveSessionResult.LiveElsewhere || (takingOver && !unknown)
            failed(why, retryAfterMs, loginExpired = result == LiveSessionResult.NotSignedIn, unknown, elsewhere)
            return
        }
        val s = result.session
        if (s.keyId == null) s.keyId = old.session.keyId
        s.streamId = streamId
        val answer = SessionAnswer.now(s, context)
        if (owner.stream !== old) {
            owner.abandon(s)
            return
        }
        val endpoints = LinkEndpoints(old.endpointOverride ?: s.ingest.first(), old.cellularOverride)
        val endpoint = endpoints.default
        val firstLink = links?.awaitFirstLink(endpoints)
        val uplink = newUplink(pipeline)
        val sink = ProtocolSink(uplink, clockUs = context.clockUs)
        val next = Stream(s, uplink, sink, old.endpointOverride, answer, old.cellularOverride)
        // Old sender off first; its last frames go nowhere useful anyway.
        links?.detach(old.uplink)
        withContext(controlDispatcher) {
            pipeline.removeSink(old.sink)
            old.sink.stop()
            // No session end: the new session takes the output over (SWIRL-137).
            old.uplink.close(sendEnd = false)
        }
        context.log(old.summary("left"))
        old.session.wipe()
        if (owner.stream !== old) {
            owner.abandon(s)
            return
        }
        owner.takeOver(next)
        replacing = null
        context.log("session ${old.session.sessionId} -> ${s.sessionId}: sending to ${endpoint.logText()}, ${s.latencyText()}")
        context.state.update {
            it.copy(
                session = s.info(), target = endpoint, uplink = uplink.status.value, senderStats = null, sink = null,
                // The live view counts lost frames for the whole stream, not per session.
                framesLostBefore = it.framesLostBefore +
                    (old.uplink.stats.value?.lostFrames(firstSender = !it.senderSwitched) ?: 0),
                senderSwitched = true,
            )
        }
        // The encoder keeps its bitrate across the switch; the new sender starts from it.
        val maxKbps = context.state.value.videoMaxKbps
        uplink.setStreamerMax(maxKbps)
        val startKbps = pipeline.videoBitrateBps?.let { it / 1_000 } ?: BitrateLimits.startKbps(maxKbps)
        val started = uplink.start(s, endpoint, startKbps, firstLink)
        if (owner.stream !== next) return // stopped: next is torn down and its session ended there
        if (!started) {
            // The secret is spent: the next attempt needs yet another session.
            failed(uplink.status.value.error ?: "sender did not start", 0, loginExpired = false, unknown = false, liveElsewhere = false)
            return
        }
        owner.onUplinkStarted(uplink)
        firstLink?.let { links?.attach(uplink, it, endpoints) }
        withContext(controlDispatcher) {
            pipeline.addSink(sink)
            sink.setAudioActive(pipeline.isAudioActive)
            sink.startTicker()
            // The new session's ingest needs a keyframe first. If it comes before the ingest
            // answers it is dropped, and the sender asks again once connected.
            pipeline.requestKeyframe()
        }
        if (owner.stream !== next) return
        policy.onSwitched(context.nowMs)
        publish()
    }

    private fun failed(why: String, retryAfterMs: Long, loginExpired: Boolean, unknown: Boolean, liveElsewhere: Boolean) {
        replacing = null
        policy.onRequestFailed(context.nowMs, retryAfterMs, loginExpired, unknown, liveElsewhere)
        context.log("new session failed: $why")
        context.state.update { it.copy(recoveryMessage = why) }
        publish()
    }

    private fun publish() {
        if (context.state.value.phase != StreamPhase.STREAMING) return
        val nowMs = context.nowMs
        context.state.update {
            it.copy(
                recovery = policy.state(nowMs),
                sessionSwitches = policy.switches,
                sessionRequestsFailed = policy.failures,
            )
        }
    }
}

/** "Stream here instead" while another phone is live with the ingest key (SW-882). Main thread. */
fun StreamController.streamHere() = switcher.streamHere()
