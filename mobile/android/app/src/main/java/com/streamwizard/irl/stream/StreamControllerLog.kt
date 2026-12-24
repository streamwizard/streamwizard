package com.streamwizard.irl.stream

import com.streamwizard.irl.net.LiveSession

// Log lines of [StreamController]: a stream's counters and a session's latency text.

/** Its per-type and sender counters (ids and numbers only). */
internal fun Stream.summary(what: String): String {
    val st = uplink.stats.value
    val sn = sink.snapshot()
    return "$what session ${session.sessionId}: per type " +
        sn.perType.entries.joinToString { (t, c) -> "$t ${c.accepted}/${c.forwarded}" } +
        ", late ${sn.lateFrames}; sender " +
        (st?.let { "accepted ${it.framesAccepted} sent ${it.framesSent} retransmits ${it.retransmits} nacks ${it.nacks} " +
            "dropped(q/nc/g/p) ${it.framesDroppedQueueFull}/${it.framesDroppedNotConnected}/${it.framesDroppedGated}/${it.framesDroppedPacer} startup ${it.framesDroppedStartup} " +
            "srtt ${it.srttUs} us keyframe req ${it.keyframeRequests}/${it.localKeyframeRequests} " +
            "bitrate ${it.bitrateKbps} kbps (${it.bitrateSource.label}, ingest ${it.bitrateTargetKbps}, fallback steps ${it.bitrateFallbackSteps})" } ?: "no stats")
}

internal fun LiveSession.info() = StreamSessionInfo(sessionId, ingest, expiresAt, latencyBudgetMs, latencyIsFallback, latencyMaxMs)

/** For the log: the session's budget, whether it is the fallback (an old rest-api), and the auto-grow max. */
internal fun LiveSession.latencyText() =
    if (latencyIsFallback) {
        "latency $latencyBudgetMs ms (fallback: no latency_ms in the session, older rest-api?)"
    } else {
        "latency $latencyBudgetMs ms"
    } + (latencyMaxMs?.let { ", auto-grow up to $it ms" } ?: "")
