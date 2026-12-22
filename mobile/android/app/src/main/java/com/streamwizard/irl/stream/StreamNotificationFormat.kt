package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.ui.screens.label
import com.streamwizard.irl.ui.screens.live.bitrateLine
import java.util.Locale

/** "0:05", "12:34" under an hour, "1:02:03" from then on (whole seconds, rounded down). */
fun formatElapsed(us: Long): String {
    val total = (us / 1_000_000).coerceAtLeast(0)
    val h = total / 3_600
    val m = total / 60 % 60
    val s = total % 60
    return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, s) else String.format(Locale.US, "%d:%02d", m, s)
}

/**
 * The streaming notification's text: sender state, elapsed time, and bitrate and links as on the
 * live screen once the sender reports (SWIRL-305) while streaming
 * ("connected · 12:34 · 4 820 kbit/s · 2 links"), or the session recovery state instead of the sender's while that is at
 * work ("reconnecting: new session · 12:34", SWIRL-132), else what the stream is doing. While the
 * microphone is muted it says so ("connected · mic muted · 12:34", SWIRL-114), and the mic
 * choice notice when given ("Bluetooth mic disconnected, using phone mic", SWIRL-115,
 * `MicNotice`). Never a key, secret or token.
 */
fun streamNotificationText(state: StreamState, micNotice: String? = null): String = when (state.phase) {
    StreamPhase.STARTING -> listOfNotNull("starting", audioStatusNote(state, micNotice)).joinToString(" · ")
    StreamPhase.STREAMING ->
        listOfNotNull(
            streamingStatusLabel(state),
            audioStatusNote(state, micNotice),
            formatElapsed(state.streamingForUs ?: 0),
            bitrateLine(state)?.text,
        ).joinToString(" · ")
    StreamPhase.STOPPING -> "stopping"
    else -> if (state.endingSessions > 0) "ending the session" else "stopped"
}

/** The notification's title in plain words (SWIRL-365). */
fun streamNotificationTitle(state: StreamState): String = when (state.phase) {
    StreamPhase.STARTING -> "Starting your stream…"
    StreamPhase.STREAMING -> "You're live"
    StreamPhase.STOPPING -> "Stopping your stream…"
    else -> if (state.endingSessions > 0) "Ending your stream…" else "Stream ended"
}

/**
 * The audio part of the status line: a microphone problem first (SWIRL-123: "no audio:
 * microphone failed (...), restarting", "mic in use by a call"), then "mic muted" (SWIRL-114),
 * then the mic choice notice (SWIRL-115); null when there is nothing to say.
 */
fun audioStatusNote(state: StreamState, micNotice: String? = null): String? =
    listOfNotNull(audioProblemLabel(state.media.audio), "mic muted".takeIf { state.micMuted }, micNotice).joinToString(" · ").ifEmpty { null }

/** "no video: <reason>, restarting" / "...; restart failed (2×), retrying" (SWIRL-123). */
fun PartHealth.Failed.label(what: String): String = "no $what: $reason" + when {
    !restartable -> ""
    restarting -> ", restarting"
    else -> "; restart failed (${failedAttempts}×), retrying"
}

/** The video failure for the status line, or null while fresh video goes out. */
fun videoProblemLabel(video: PartHealth): String? = (video as? PartHealth.Failed)?.label("video")

/** The microphone problem for the status line, or null. */
fun audioProblemLabel(audio: PartHealth): String? = when (audio) {
    is PartHealth.Failed -> audio.label("audio")
    is PartHealth.Taken -> audio.reason
    PartHealth.Ok, PartHealth.Off -> null
}

/**
 * Whether the status line shows a problem (screen colour): no fresh video or audio, session
 * recovery at work, a sender that is not connected, or a mic choice notice (SWIRL-115).
 */
fun streamStatusIsProblem(state: StreamState, micNotice: String? = null): Boolean =
    state.phase == StreamPhase.STREAMING && (
        micNotice != null ||
            state.media.video is PartHealth.Failed ||
            state.media.audio is PartHealth.Failed ||
            state.media.audio is PartHealth.Taken ||
            state.recovery != RecoveryState.NONE ||
            state.uplink?.state != UplinkState.CONNECTED
        )

/** The mute button the notification offers next to Stop (SWIRL-114). */
enum class NotificationMuteAction { MUTE, UNMUTE }

/** Mute while live and unmuted, Unmute while live and muted; none when not live. */
fun notificationMuteAction(state: StreamState): NotificationMuteAction? = when {
    !state.isLive -> null
    state.micMuted -> NotificationMuteAction.UNMUTE
    else -> NotificationMuteAction.MUTE
}

/**
 * The notification's extra line about the account token (SWIRL-94), or null while it is fine.
 * Only a hint: a refresh failure never stops or changes the stream.
 */
fun accountNotificationLine(health: TokenHealth): String? = when (health) {
    TokenHealth.Initializing, is TokenHealth.Ok -> null
    is TokenHealth.Retrying -> "Account: can't renew your sign-in, still trying"
    is TokenHealth.Expired -> "Account: sign-in expired, still trying"
    TokenHealth.SignedOut -> "Account: signed out, the stream can't end cleanly"
}

/**
 * Posts at once when [key] changes (phase or sender state), else at most every [intervalMs]
 * (the elapsed time, bitrate and links), so the notification is not rebuilt on every 500 ms state
 * refresh or bitrate step.
 */
class NotificationThrottle(private val intervalMs: Long) {
    private var lastKey: Any? = null
    private var lastPostMs = Long.MIN_VALUE

    fun shouldPost(key: Any, nowMs: Long): Boolean {
        val due = key != lastKey || lastPostMs == Long.MIN_VALUE || nowMs - lastPostMs >= intervalMs
        if (due) {
            lastKey = key
            lastPostMs = nowMs
        }
        return due
    }
}

/**
 * The stream's one status while streaming, in this order (the first that applies):
 * 1. a video failure (SWIRL-123: the picture is frozen; local, and only the streamer can fix
 *    what restarts do not),
 * 2. session recovery at work (SWIRL-132),
 * 3. the sender state.
 * So "connected" only shows while fresh video goes out and the sender has an answering session.
 * Audio problems and the mute are the second part of the line ([audioStatusNote]).
 */
fun streamingStatusLabel(state: StreamState): String =
    videoProblemLabel(state.media.video) ?: state.recovery.label ?: (state.uplink?.state ?: UplinkState.STARTING).label()

/**
 * What makes the notification change at once: the phase and title, the shown status (sender, recovery,
 * media), the mute state (its text and its button) and the account line.
 */
fun streamNotificationKey(state: StreamState, health: TokenHealth = TokenHealth.Initializing, micNotice: String? = null): Any =
    NotificationKey(
        state.phase,
        streamNotificationTitle(state),
        state.uplink?.state,
        state.recovery,
        state.micMuted,
        videoProblemLabel(state.media.video),
        audioProblemLabel(state.media.audio),
        accountNotificationLine(health),
        micNotice,
    )

private data class NotificationKey(
    val phase: StreamPhase,
    val title: String,
    val uplink: UplinkState?,
    val recovery: RecoveryState,
    val micMuted: Boolean,
    val video: String?,
    val audio: String?,
    val accountLine: String?,
    val micNotice: String?,
)
