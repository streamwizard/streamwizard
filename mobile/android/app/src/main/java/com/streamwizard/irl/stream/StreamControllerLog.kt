package com.streamwizard.irl.stream

import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.stream.StreamController.Stream

// Log lines of [StreamController]: a stream's counters and a session's latency text.

/** Per-type and sender counters of [s] (ids and numbers only). */
internal fun StreamController.logSummary(what: String, s: Stream) {
    val st = s.uplink.stats.value
    val sn = s.sink.snapshot()
    log(
        "$what session ${s.session.sessionId}: per type " +
            sn.perType.entries.joinToString { (t, c) -> "$t ${c.accepted}/${c.forwarded}" } +
            ", late ${sn.lateFrames}; sender " +
            (st?.let { "accepted ${it.framesAccepted} sent ${it.framesSent} retransmits ${it.retransmits} nacks ${it.nacks} " +
                "dropped(q/nc/g/p) ${it.framesDroppedQueueFull}/${it.framesDroppedNotConnected}/${it.framesDroppedGated}/${it.framesDroppedPacer} startup ${it.framesDroppedStartup} " +
                "srtt ${it.srttUs} us keyframe req ${it.keyframeRequests}/${it.localKeyframeRequests} " +
                "bitrate ${it.bitrateKbps} kbps (${it.bitrateSource.label}, ingest ${it.bitrateTargetKbps}, fallback steps ${it.bitrateFallbackSteps})" } ?: "no stats"),
    )
}

internal fun LiveSession.info() = StreamSessionInfo(sessionId, ingest, expiresAt, latencyBudgetMs, latencyIsFallback, latencyMaxMs)

/** For the log: the session's budget, whether it is the fallback (an old rest-api), and the auto-grow max. */
internal fun LiveSession.latencyText() =
    if (latencyIsFallback) {
        "latency $latencyBudgetMs ms (fallback: no latency_ms in the session, older rest-api?)"
    } else {
        "latency $latencyBudgetMs ms"
    } + (latencyMaxMs?.let { ", auto-grow up to $it ms" } ?: "")
