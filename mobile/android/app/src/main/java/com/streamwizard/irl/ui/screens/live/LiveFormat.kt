package com.streamwizard.irl.ui.screens.live

import android.os.PowerManager
import com.streamwizard.irl.net.LimitState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.stream.PartHealth
import com.streamwizard.irl.stream.RecordingProblem
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.Status
import java.util.Locale

/** Narrow no-break space: the thin thousands separator of the design ("4 820"). */
const val THIN_SPACE = ' '

/** "1:24:07" from an hour on, else "4:07". */
fun liveDurationText(us: Long): String {
    val s = maxOf(0L, us) / 1_000_000
    val h = s / 3_600
    val m = s % 3_600 / 60
    val sec = s % 60
    return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, sec) else String.format(Locale.US, "%d:%02d", m, sec)
}

/** "1 234" with a thin space between thousands. */
fun thousandsText(n: Long): String = String.format(Locale.US, "%,d", n).replace(',', THIN_SPACE)

/** "4 820 kbit/s" with a thin space between thousands. */
fun kbpsText(kbps: Long): String = thousandsText(kbps) + " kbit/s"

/** Before live, in plain words (SWIRL-371): the stream starts at a low bitrate and climbs. */
const val START_QUALITY_TEXT = "Quality starts low and goes up"

/** "2.1 Mbit/s". */
fun mbpsText(kbps: Long): String = String.format(Locale.US, "%.1f Mbit/s", kbps / 1000.0)

/** "Down 0:14" for a link down that long; "Down" when unknown. */
fun downText(downUs: Long?): String =
    if (downUs == null || downUs == Long.MAX_VALUE) "Down" else "Down " + liveDurationText(downUs)

fun LinkKind.displayName(): String = when (this) {
    LinkKind.WIFI -> "Wi-Fi"
    LinkKind.CELLULAR -> "Cellular"
    LinkKind.ETHERNET -> "USB / Ethernet" // a USB-tethered phone is an Ethernet network (SWIRL-73)
    LinkKind.RELAY -> "Relay"
    LinkKind.OTHER -> "Other"
}

/**
 * The phone chip's colour for its heat ([PhoneHealth.heat]): plain (null) below CRITICAL, bad from
 * CRITICAL (SWIRL-350).
 */
fun heatStatus(heat: Int): Status? = if (heat >= PowerManager.THERMAL_STATUS_CRITICAL) Status.Bad else null

/** "38 °C", or with the [heatWord] "48 °C too hot"; [fahrenheit]: "100 °F". */
fun temperatureText(celsius: Double, heat: String?, fahrenheit: Boolean = false): String =
    String.format(Locale.US, if (fahrenheit) "%.0f °F" else "%.0f °C", if (fahrenheit) celsiusToFahrenheit(celsius) else celsius) +
        (heat?.let { " $it" } ?: "")

fun celsiusToFahrenheit(celsius: Double): Double = celsius * 9 / 5 + 32

/** The status plate's second line. */
data class BitrateLine(val text: String, val lowered: Boolean)

/**
 * "4 820 kbit/s · 2 links", or "1 900 kbit/s · lowered" while a link limit capped the bitrate
 * because the other links are gone ([LimitState.CAPPED]). Null before the sender reports. The
 * encoder's rate: the sender's number does not know the maximum in force, so it is cut to
 * [StreamState.videoMaxKbps] (a power cap; heat sets none since SWIRL-350).
 */
fun bitrateLine(state: StreamState): BitrateLine? {
    val kbps = minOf(state.senderStats?.bitrateKbps ?: return null, state.videoMaxKbps.toLong())
    if (state.links.any { it.limitState == LimitState.CAPPED }) return BitrateLine("${kbpsText(kbps)} · lowered", true)
    val alive = state.links.count { it.alive }
    return BitrateLine("${kbpsText(kbps)} · $alive ${if (alive == 1) "link" else "links"}", false)
}

/** A button on the banner (SWIRL-371); [label] is its text. */
enum class BannerAction(val label: String) { SIGN_IN("Sign in"), STREAM_HERE("Stream here instead") }

/** How a notice looks (SWIRL-377): colour and icon, the words say it too. */
enum class NoticeTone { INFO, WARN, ERROR }

/**
 * A live notice. [timed] ones fade after [TIMED_NOTICE_MS] ([TimedNotices]); the rest stay until
 * their state clears, since [troubleBanner] derives them from the state (SWIRL-377).
 */
data class TroubleBanner(
    val title: String,
    val body: String,
    val action: BannerAction? = null,
    val tone: NoticeTone = NoticeTone.WARN,
    val timed: Boolean = false,
)

/** Recovery waits for a fresh sign-in (SessionRecovery): it then asks for a new session by itself. */
val LOGIN_EXPIRED_BANNER = TroubleBanner(
    "Sign in again to keep streaming",
    "Viewers see nothing until you sign in. Then the stream reconnects by itself.",
    BannerAction.SIGN_IN,
    NoticeTone.ERROR,
)

val WAITING_FOR_NETWORK_BANNER = TroubleBanner("Waiting for network", "Your phone has no internet. The stream comes back when it does.", tone = NoticeTone.ERROR)

/** Another phone went live with the same ingest key (SW-882); only the button brings the stream back here. */
val LIVE_ELSEWHERE_BANNER = TroubleBanner(
    "You're live on another phone",
    "Viewers see that phone now, not this one.",
    BannerAction.STREAM_HERE,
)

val RECONNECTING_BANNER = TroubleBanner("Reconnecting", "Connection to the server dropped. Reconnecting…", tone = NoticeTone.ERROR)

/** The camera or the video encoder stopped; the watchdog restarts it until it works (SWIRL-123). */
val NO_VIDEO_BANNER = TroubleBanner(
    "No video",
    "Viewers see a frozen picture. Restarting the camera. If another app uses it, close that app.",
    tone = NoticeTone.ERROR,
)

/** No encoder on this phone takes the chosen format: a restart cannot help. */
val NO_ENCODER_BANNER = TroubleBanner(
    "No video",
    "This phone can't stream in this video format. Stop, then pick another one in Settings, Video.",
    tone = NoticeTone.ERROR,
)

val NO_SOUND_BANNER = TroubleBanner("No sound", "Viewers can't hear you. Restarting the mic.", tone = NoticeTone.ERROR)

val VPN_BANNER = TroubleBanner(
    "VPN blocks bonding",
    "All links go through the VPN, so no bonding. Exclude StreamWizard in your VPN app (split tunnelling), or turn the VPN off.",
)

private fun noSoundBanner(audio: PartHealth): TroubleBanner? = when (audio) {
    PartHealth.Ok, PartHealth.Off -> null
    is PartHealth.Taken -> TroubleBanner(
        "No sound",
        "${audio.reason.replaceFirstChar { it.uppercase() }}. Viewers hear you again once it's free.",
        tone = NoticeTone.ERROR,
    )
    is PartHealth.Failed -> NO_SOUND_BANNER
}

/**
 * While streaming: session recovery first, then no video, then an urgent battery, memory or heat
 * warning (the stream may stop soon, SWIRL-124), then all links down, then no sound, then one link
 * that is down (one that never answered yet is still coming up, not lost), then the other power
 * warnings, then a VPN that blocks bonding (SWIRL-210), then the mic choice notice
 * ([micNotice], `MicNotice`: the chosen mic is not connected, SWIRL-341), then a problem with the
 * phone [recording]; null when all is well.
 */
fun troubleBanner(state: StreamState, micNotice: String? = null, recording: RecordingProblem? = null): TroubleBanner? {
    if (state.phase != StreamPhase.STREAMING) return null
    // Plain words per state; the raw error ([StreamState.recoveryMessage]) stays in the event log (SWIRL-371).
    when (state.recovery) {
        RecoveryState.NONE -> Unit
        RecoveryState.LOGIN_EXPIRED -> return LOGIN_EXPIRED_BANNER
        RecoveryState.LIVE_ELSEWHERE -> return LIVE_ELSEWHERE_BANNER
        RecoveryState.WAITING_FOR_NETWORK -> return WAITING_FOR_NETWORK_BANNER
        RecoveryState.NEW_SESSION -> return RECONNECTING_BANNER
    }
    (state.media.video as? PartHealth.Failed)?.let { return if (it.restartable) NO_VIDEO_BANNER else NO_ENCODER_BANNER }
    val power = state.powerWarning?.let { TroubleBanner(it.title, it.body, tone = if (it.urgent) NoticeTone.ERROR else NoticeTone.WARN) }
    if (state.powerWarning?.urgent == true) return power
    val down = state.links.filter { !it.alive && it.lastRxAgeUs != Long.MAX_VALUE }
    val up = state.links.filter { it.alive }.map { it.kind.displayName() }.distinct()
    if (down.isNotEmpty() && up.isEmpty()) return TroubleBanner("All connections lost", "Reconnecting…", tone = NoticeTone.ERROR)
    noSoundBanner(state.media.audio)?.let { return it }
    if (down.isEmpty()) {
        return power
            ?: (if (state.vpnBlocksBonding) VPN_BANNER else null)
            ?: micNotice?.let { TroubleBanner("Microphone", it) }
            ?: recording?.let { TroubleBanner(it.title, it.body) }
    }
    return TroubleBanner("${down.first().kind.displayName()} connection lost", "Streaming on ${up.joinToString(" and ")} only.")
}
