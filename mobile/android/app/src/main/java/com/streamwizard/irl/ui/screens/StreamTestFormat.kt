package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.auth.clockTime
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.FrameStats
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.net.BitrateSource
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LimitState
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.RenewalState
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.stream.audioProblemLabel
import com.streamwizard.irl.stream.videoProblemLabel
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Parses the Stream test screen's debug ingest override: `host:port` or `[v6]:port`, port
 * 1..65535. Null for anything else (blank means "no override", which the caller checks first).
 */
fun parseIngestOverride(text: String): IngestEndpoint? {
    val t = text.trim()
    val colon = t.lastIndexOf(':')
    if (colon <= 0 || colon == t.length - 1) return null
    var host = t.substring(0, colon)
    val port = t.substring(colon + 1).toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
    if (host.startsWith('[')) {
        if (!host.endsWith(']') || host.length < 3) return null
        host = host.substring(1, host.length - 1)
    } else if (':' in host) {
        return null // a bare IPv6 address needs brackets
    }
    if (host.isBlank() || host.any { it.isWhitespace() || it == '/' || it == '[' || it == ']' }) return null
    return IngestEndpoint(host, port)
}

private val HOUR_MINUTE = DateTimeFormatter.ofPattern("HH:mm")

/** The Stream test screen's account token line (SWIRL-94). Times only, never a token. */
fun tokenHealthText(health: TokenHealth, zone: ZoneId): String = "Account token: " + when (health) {
    TokenHealth.Initializing -> "loading"
    is TokenHealth.Ok -> "OK, valid until ${HOUR_MINUTE.format(health.expiresAt.atZone(zone))}"
    is TokenHealth.Retrying -> "refresh failing since ${clockTime(health.since, zone)} (${health.cause.label}), retrying"
    is TokenHealth.Expired -> "expired, refresh failing since ${clockTime(health.since, zone)} (${health.cause.label}), retrying"
    TokenHealth.SignedOut -> "signed out"
}

/** Banner on the Stream test screen when the account was signed out (the stream keeps going). */
const val SIGNED_OUT_BANNER = "Signed out: the session end will fail. Sign in again after Stop."

fun UplinkState.label(): String = when (this) {
    UplinkState.IDLE -> "idle"
    UplinkState.STARTING -> "starting"
    UplinkState.CONNECTING -> "connecting"
    UplinkState.CONNECTED -> "connected"
    UplinkState.DISCONNECTED -> "disconnected"
    UplinkState.STOPPED -> "stopped"
    UplinkState.FAILED -> "failed"
}

private val TYPE_ORDER = listOf(FrameType.KEY, FrameType.DELTA, FrameType.CONFIG, FrameType.AUDIO, FrameType.AUDIO_CONFIG)

/** How the camera handles the preview coming and going (SWIRL-98), for the stats block. */
data class PreviewStatus(
    /** "stage" / "camera"; null while the camera is off. */
    val mode: String?,
    val reconfigurations: Int,
    val maxFrameGapUs: Long,
    val longFrameGaps: Long,
)

fun PipelineSnapshot.previewStatus() = PreviewStatus(
    mode = previewMode,
    reconfigurations = previewReconfigurations,
    maxFrameGapUs = stats?.maxFrameGapUs ?: 0,
    longFrameGaps = stats?.longFrameGaps ?: 0,
)

/** Session recovery (SWIRL-132) for the stats block: what it does, and how often it switched. */
data class SessionRecoveryStatus(
    val state: RecoveryState,
    val switches: Int,
    val failedRequests: Int,
    /** Why the last request failed; no secrets. */
    val lastFailure: String?,
)

fun StreamState.recoveryStatus() = SessionRecoveryStatus(recovery, sessionSwitches, sessionRequestsFailed, recoveryMessage)

/** Session renewal (SWIRL-140) for the stats block only: what it does, how often, and when next. */
data class SessionRenewalStatus(
    val state: RenewalState,
    val renewals: Int,
    val failures: Int,
    /** Until the next renewal may go out; null when none is planned. */
    val nextInUs: Long?,
    /** Why the last request failed; no secrets. */
    val lastFailure: String?,
)

fun StreamState.renewalStatus() =
    SessionRenewalStatus(renewal, sessionRenewals, sessionRenewFailures, nextRenewalAtUs?.let { maxOf(0L, it - nowUs) }, renewalMessage)

/** "45 s", "12 min 5 s", "22 h 59 min". */
fun shortDurationText(us: Long): String {
    val s = maxOf(0L, us) / 1_000_000
    return when {
        s < 60 -> "$s s"
        s < 3_600 -> "${s / 60} min ${s % 60} s"
        else -> "${s / 3_600} h ${s % 3_600 / 60} min"
    }
}

/** Media health (SWIRL-123) for the stats block: problems and the watchdog's restarts. */
data class MediaStatus(
    /** The video failure, or null while fresh video goes out. */
    val videoProblem: String?,
    val audioProblem: String?,
    val videoRestarts: Int,
    val audioRestarts: Int,
)

fun StreamState.mediaStatus() = MediaStatus(videoProblemLabel(media.video), audioProblemLabel(media.audio), videoRestarts, audioRestarts)

/**
 * The bitrate now applied and where it came from (SWIRL-38): "3000 kbit/s (ingest)",
 * "1400 kbit/s (fallback, 2 steps)", "2500 kbit/s (none yet, start)".
 */
fun bitrateTargetText(s: SenderStats): String = "${s.bitrateKbps} kbit/s (" + when (s.bitrateSource) {
    BitrateSource.INGEST -> "ingest"
    BitrateSource.FALLBACK -> "fallback, ${s.bitrateFallbackSteps} step${if (s.bitrateFallbackSteps == 1L) "" else "s"}"
    BitrateSource.NONE -> "none yet, start"
    BitrateSource.LINK_LIMIT -> "link limit"
} + ")"

/**
 * One link of the sender (SWIRL-35, SWIRL-36) for the stats block: kind, alive (`*` = carries the
 * video), RTT ± its variation, originals in flight (datagrams, KiB), delivered rate, loss, video
 * share. E.g. `wifi alive*, rtt 12.3±1.5 ms, flight 31/36 KiB, 2768 kbit/s, loss 0.0%, video 50%`.
 * A link with a limit (SWIRL-37) adds it, with a marker when the limit holds video off it, is
 * lifted or caps the bitrate: `, max 10% held` / `over` / `capped`. No address, key or id.
 */
fun linkStatusText(l: SenderLinkStats): String = linkStatsCore(l) + linkLimitSuffix(l)

/** The per-link limit part of [linkStatusText]: empty without a limit. */
fun linkLimitSuffix(l: SenderLinkStats): String {
    if (l.limitPercent >= LinkLimits.MAX) return ""
    val mark = when (l.limitState) {
        LimitState.FREE -> ""
        LimitState.HELD -> " held"
        LimitState.OVER -> " over"
        LimitState.CAPPED -> " capped"
    }
    return ", max ${l.limitPercent}%$mark"
}

private fun linkStatsCore(l: SenderLinkStats): String = String.format(
    Locale.US,
    "%s %s, rtt %s, flight %d/%d KiB, %d kbit/s, loss %.1f%%, video %.0f%%",
    l.kind.label,
    (if (l.alive) "alive" else "dead") + (if (l.primary) "*" else ""),
    if (l.srttUs > 0) String.format(Locale.US, "%.1f±%.1f ms", l.srttUs / 1e3, l.rttvarUs / 1e3) else "-",
    l.inflightPackets,
    l.inflightBytes / 1024,
    l.deliveredKbps,
    l.lossPermille / 10.0,
    l.videoSharePermille / 10.0,
)

/** The monospace stats block of the Stream test screen. */
fun streamTestStatsText(
    status: ProtocolUplink.Status?,
    stats: SenderStats?,
    sink: ProtocolSink.Snapshot?,
    target: IngestEndpoint?,
    streamingForUs: Long?,
    preview: PreviewStatus? = null,
    recovery: SessionRecoveryStatus? = null,
    renewal: SessionRenewalStatus? = null,
    /** The video encoder's output over the last second (`FrameStats`), bps. */
    encoderOutBps: Long? = null,
    media: MediaStatus? = null,
    /** The sender's links (SWIRL-35), one line each. */
    links: List<SenderLinkStats> = emptyList(),
): String = buildString {
    fun line(label: String, value: String) = append(label.padEnd(16)).append(value).append('\n')
    target?.let { line("sending to", "${it.host}:${it.port}") }
    val recovering = recovery?.state?.label
    val videoProblem = media?.videoProblem
    if (videoProblem != null) {
        // Never "connected" while no fresh video goes out (SWIRL-123).
        line("state", videoProblem)
    } else if (recovering != null) {
        // Never the sender's "connected" during a session switch (SWIRL-132).
        line("state", recovering)
    } else {
        status?.let { st -> line("state", st.state.label() + (st.failReason?.let { " (${it.label})" } ?: "")) }
    }
    media?.audioProblem?.let { line("audio", it) }
    media?.takeIf { it.videoRestarts + it.audioRestarts > 0 }?.let { line("media restarts", "video ${it.videoRestarts}, audio ${it.audioRestarts}") }
    status?.error?.let { line("error", it) }
    status?.latencyMs?.let { ms -> line("latency budget", "$ms ms" + if (status.latencyIsFallback) " (fallback, not from the session)" else " (session)") }
    recovery?.let { r ->
        line("session switch", "${r.switches} (failed requests ${r.failedRequests})")
        r.lastFailure?.let { line("last failure", it) }
    }
    renewal?.let { r ->
        line(
            "renewals",
            "${r.renewals} (failed ${r.failures}), ${r.state.label}" + (r.nextInUs?.takeIf { r.state == RenewalState.SCHEDULED }?.let { ", next in ${shortDurationText(it)}" } ?: ""),
        )
        r.lastFailure?.let { line("renew failure", it) }
    }
    streamingForUs?.let { line("streaming for", String.format(Locale.US, "%.0f s", it / 1e6)) }
    preview?.mode?.let { mode ->
        line("preview", "$mode (rebuilt ${preview.reconfigurations})")
        line(
            "video gap",
            String.format(Locale.US, "max %.0f ms, %d gaps >= %d ms", preview.maxFrameGapUs / 1e3, preview.longFrameGaps, FrameStats.LONG_GAP_US / 1_000),
        )
    }
    stats?.let { s ->
        line("rtt", if (s.srttUs > 0) String.format(Locale.US, "%.1f ms", s.srttUs / 1e3) else "-")
        links.forEach { line("link ${it.linkId}", linkStatusText(it)) }
        if (s.handshakeUs > 0) line("handshake", String.format(Locale.US, "%.1f ms", s.handshakeUs / 1e3))
        line("frames", "accepted ${s.framesAccepted}, sent ${s.framesSent}")
        line("dropped", "queue full ${s.framesDroppedQueueFull}, not connected ${s.framesDroppedNotConnected}, gated ${s.framesDroppedGated}, pacer ${s.framesDroppedPacer}")
        line("media sent", String.format(Locale.US, "%.2f MB", s.mediaBytesSent / 1e6))
        line("datagrams", "sent ${s.datagramsSent}, data ${s.dataSent}, received ${s.received}")
        line("retransmits", "${s.retransmits} (tail probes ${s.tailProbes}), nacks ${s.nacks}")
        line("acks", "${s.acks}, unacked ${s.unacked} (${s.unackedBytes / 1024} KiB)")
        line("queue", "${s.queuedFrames} frames, ${s.queuedBytes / 1024} KiB")
        line(
            "pacing",
            String.format(Locale.US, "%d kbit/s, %d packets waiting, oldest %.1f ms", s.pacingRateKbps, s.pacerQueuedPackets, s.pacerQueueUs / 1e3),
        )
        if (s.sendErrors + s.recvErrors + s.openErrors + s.rxDropped + s.framesRejected > 0) {
            line("errors", "send ${s.sendErrors}, recv ${s.recvErrors}, auth ${s.openErrors}, rx drop ${s.rxDropped}, rejected ${s.framesRejected}")
        }
        line("keyframe req", "ingest ${s.keyframeRequests}, local ${s.localKeyframeRequests}")
        line("bitrate target", bitrateTargetText(s))
    }
    status?.bitrateMaxKbps?.let { line("bitrate max", "$it kbit/s") }
    encoderOutBps?.let { line("encoder out", "${it / 1_000} kbit/s") }
    stats?.let { line("send rate", "${it.sendRateKbps} kbit/s") }
    status?.let { st ->
        line("to encoder", "keyframes ${st.keyframeRequestsForwarded}, bitrate ${st.bitrateTargetKbps?.let { "$it kbit/s" } ?: "-"}")
    }
    sink?.let { sn ->
        append("frames per type (queued/handed over)\n")
        for (t in TYPE_ORDER) {
            val c = sn.perType[t] ?: continue
            line("  ${t.name.lowercase(Locale.US)}", "${c.accepted}/${c.forwarded}")
        }
        if (sn.lateFrames > 0 || sn.errors > 0) line("merger", "late ${sn.lateFrames}, errors ${sn.errors}")
    }
}.trimEnd()

internal fun LinkTransport.displayName(): String = when (this) {
    LinkTransport.WIFI -> "Wi-Fi"
    LinkTransport.CELLULAR -> "Cellular"
    LinkTransport.ETHERNET -> "USB / Ethernet"
    LinkTransport.RELAY -> "Relay"
}

/** A manual link share slider's text (SWIRL-212): the link kind and its share. */
fun linkShareText(t: LinkTransport, share: Int): String = "${t.displayName()}: $share"

/** A "Max share" slider's text (SWIRL-37): "Wi-Fi: no limit", "Cellular: max 10%", "USB / Ethernet: off". */
fun linkLimitText(t: LinkTransport, limit: Int): String = "${t.displayName()}: " + when {
    limit >= LinkLimits.MAX -> "no limit"
    limit <= 0 -> "off"
    else -> "max $limit%"
}

/** The heading of the per-link limits (SWIRL-37). */
const val LINK_LIMITS_TITLE = "Links: the video is split automatically. Max share per link:"

/** The label of the "keep the limit" switch (SWIRL-37, [WhenAlone.KEEP_LIMIT]). */
const val KEEP_LIMIT_LABEL = "Keep the max share when the other links drop out (lower quality)"
