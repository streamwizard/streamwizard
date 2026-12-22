package com.streamwizard.irl.settings

import com.streamwizard.irl.net.LiveSession
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The stream delay the streamer asks for (SWIRL-374): the `latency_ms` of the create request.
 * The session's answer decides; it may be lower (the server caps it). Locked while live.
 */
object StreamDelay {
    const val DEFAULT_MS = 2_000
    const val STEP_MS = 100

    /** Above this a custom delay is allowed but not recommended. */
    const val RECOMMENDED_MAX_MS = 5_000
    val RANGE_MS: IntRange = LiveSession.LATENCY_RANGE_MS

    /** Auto-grow delay (SWIRL-392, off by default): the `latency_max_ms` the create request asks for when on. */
    const val AUTO_GROW_MAX_MS = 10_000

    /** The named choices everyone sees; any other saved value is "custom" (set under Advanced). */
    enum class Preset(val label: String, val ms: Int, val hint: String) {
        HOME("Home / Wi-Fi", 1_000, "Lowest delay. For steady home or venue Wi-Fi."),
        CITY("City / 4G-5G", 2_000, "For walking around town on mobile data."),
        REMOTE("Remote / forest", 5_000, "For weak signal far from towns. Viewers see you 5 s later."),
    }

    /** The preset for [ms]; null for a custom value. */
    fun preset(ms: Int): Preset? = Preset.entries.firstOrNull { it.ms == ms }

    /** [ms] on the 0.1 s grid inside [RANGE_MS]; null (nothing saved) is the default. */
    fun normalize(ms: Int?): Int = ms?.let { (it / STEP_MS.toFloat()).roundToInt() * STEP_MS }?.coerceIn(RANGE_MS) ?: DEFAULT_MS

    /** "2 s", "7.5 s". */
    fun label(ms: Int): String = if (ms % 1_000 == 0) "${ms / 1_000} s" else String.format(Locale.US, "%.1f s", ms / 1_000.0)

    /** The presets row's note: the chosen preset's sentence, or where the custom value is set. */
    fun presetText(ms: Int): String = preset(ms)?.hint ?: "Custom: ${label(ms)} (set under Advanced)."
}
