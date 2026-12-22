package com.streamwizard.irl.ui.screens.live

import android.os.PowerManager
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.settings.StreamDelay
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import java.util.Locale

/** The status plate's third line (SWIRL-295): frame rate, ping and lost frames; null is not known yet. */
data class StreamInfo(val fps: Double?, val rttMs: Long?, val lostFrames: Long?)

/**
 * "30 fps · 42 ms · 0 lost" (the ms is the ping); a dash for a value not known yet. No more words:
 * a wider status plate reaches past the warning banner's left edge at font scale 1.3.
 */
fun streamInfoText(info: StreamInfo): String {
    val fps = info.fps?.let { String.format(Locale.US, "%.0f", it) } ?: "–"
    val rtt = info.rttMs?.let(::thousandsText) ?: "–"
    val lost = info.lostFrames?.let(::thousandsText) ?: "–"
    return "$fps fps · $rtt ms · $lost lost"
}

/**
 * The link sheet's auto-grow line (SWIRL-392): "Delay 2 s · can grow to 10 s" while streaming on a
 * session with auto-grow; null otherwise (off shows nothing). The delay is the ingest's current one
 * (SWIRL-391), the start delay until the ingest sent it.
 */
fun autoGrowDelayText(state: StreamState): String? {
    val s = state.session?.takeIf { state.phase == StreamPhase.STREAMING } ?: return null
    val max = s.latencyMaxMs ?: return null
    return "Delay ${StreamDelay.label(state.liveDelayMs ?: s.latencyMs)} · can grow to ${StreamDelay.label(max)}"
}

/**
 * "Back to normal delay" works (SWIRL-391): the ingest sent its delay (so it knows the reset) and it
 * grew past the session's start delay.
 */
fun canResetDelay(state: StreamState): Boolean {
    val start = state.session?.takeIf { it.latencyMaxMs != null }?.latencyMs ?: return false
    return (state.liveDelayMs ?: return false) > start
}

/**
 * The heat word for the chip's heat (`PowerManager.THERMAL_STATUS_*`, [PhoneHealth.heat]): the one
 * mapping for the phone chip and the power banner's "Phone is …" (SWIRL-346). None below CRITICAL,
 * the only heat the app acts on (SWIRL-350).
 */
fun heatWord(heat: Int): String? = if (heat >= PowerManager.THERMAL_STATUS_CRITICAL) "too hot" else null

/**
 * The info line's values (SWIRL-119): the encoder's frame rate over the last second, the sender's
 * smoothed round trip, and every frame the stream dropped ([StreamState.framesLost], across
 * session switches; unknown until a sender reported).
 */
fun streamInfo(state: StreamState): StreamInfo {
    val s = state.senderStats
    return StreamInfo(
        fps = state.pipeline?.stats?.fps,
        rttMs = s?.srttUs?.takeIf { it > 0 }?.let { it / 1_000 },
        lostFrames = state.framesLost.takeIf { s != null || state.framesLostBefore > 0 },
    )
}

/**
 * The status pill says RECONNECTING (warn colour) instead of LIVE while streaming without a
 * working connection: session recovery runs, the sender lost its connection, or no link is alive.
 * Not a sender's first CONNECTING (no answer yet, `handshakeUs` 0), and not an empty link list
 * alone: the stream turns STREAMING while the sender still connects, before the first link numbers.
 * A CONNECTING after the sender had answered counts.
 * A link whose OS network is lost counts as dead at once, before the sender's own timeout (SWIRL-352).
 */
fun reconnecting(state: StreamState): Boolean {
    val sender = state.senderStats
    return state.recovery != RecoveryState.NONE ||
        sender?.state in LOST ||
        (sender?.state == UplinkState.CONNECTING && sender.handshakeUs > 0) ||
        (state.links.isNotEmpty() && state.links.none { it.alive && hasNetwork(state, it.linkId) })
}

private fun hasNetwork(state: StreamState, linkId: Int) = state.linkNetworks?.contains(linkId) ?: true

private val LOST = setOf(UplinkState.DISCONNECTED, UplinkState.FAILED, UplinkState.STOPPED)
