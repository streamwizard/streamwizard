package com.streamwizard.irl.media.camera

import android.content.Context
import androidx.core.content.edit
import com.streamwizard.irl.media.gl.PipCorner
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipSize
import kotlinx.serialization.json.Json

/**
 * Picture-in-picture choices saved on the phone (SWIRL-347): off by default, the back camera big.
 * Kept apart from [CameraSettings]: the camera switcher saves its whole cached copy of those, which
 * would overwrite a PiP change made since.
 */
data class PipSettings(
    val enabled: Boolean = false,
    val frontBig: Boolean = false,
    /** Place and look of the small picture (SWIRL-514): the active layout's ([com.streamwizard.irl.overlay.Layout.pip]). */
    val look: PipLook = PipLook(),
    /** The last custom border colours (SWIRL-515), 0xAARRGGBB, newest first, at most [MAX_RECENT_COLOURS]. */
    val recentColours: List<Long> = emptyList(),
) {
    val layout: PipLayout get() = PipLayout(look, frontBig)

    /** [argb] first in [recentColours], once, the oldest dropped past [MAX_RECENT_COLOURS]. */
    fun withRecentColour(argb: Long) = copy(recentColours = (listOf(argb) + recentColours.filter { it != argb }).take(MAX_RECENT_COLOURS))

    companion object {
        const val MAX_RECENT_COLOURS = 5
    }
}

interface PipSettingsStore {
    fun load(): PipSettings

    fun save(settings: PipSettings)
}

/** In the camera settings' file, so a settings reset (SWIRL-126) clears these too. */
class SharedPreferencesPipSettings(context: Context) : PipSettingsStore {
    private val prefs = context.applicationContext.getSharedPreferences(SharedPreferencesCameraSettings.FILE_NAME, Context.MODE_PRIVATE)

    override fun load() = PipSettings(
        enabled = prefs.getBoolean(KEY_ENABLED, false),
        frontBig = prefs.getBoolean(KEY_FRONT_BIG, false),
        look = decodeLook(prefs.getString(KEY_LOOK, null))
            // Saved before SWIRL-514: the corner and size, moved over as the same place.
            ?: PipLook.of(PipCorner.fromKey(prefs.getString(KEY_CORNER, null)), PipSize.fromKey(prefs.getString(KEY_SIZE, null))),
        recentColours = decodeColours(prefs.getString(KEY_RECENT_COLOURS, null)),
    )

    override fun save(settings: PipSettings) {
        prefs.edit {
            putBoolean(KEY_ENABLED, settings.enabled)
            putBoolean(KEY_FRONT_BIG, settings.frontBig)
            putString(KEY_LOOK, json.encodeToString(PipLook.serializer(), settings.look))
            putString(KEY_RECENT_COLOURS, settings.recentColours.joinToString(",") { it.toString(16) })
        }
    }

    internal companion object {
        val json = Json {
            ignoreUnknownKeys = true
            coerceInputValues = true
        }

        /** Broken or missing: null. */
        fun decodeLook(text: String?): PipLook? = text?.let { runCatching { json.decodeFromString(PipLook.serializer(), it).clamped() }.getOrNull() }

        /** Hex ARGB values with commas; none saved (before SWIRL-515) or broken ones: left out. */
        fun decodeColours(text: String?): List<Long> =
            text.orEmpty().split(",").mapNotNull { it.toLongOrNull(16)?.takeIf { v -> v in 0..0xFFFFFFFFL } }.take(PipSettings.MAX_RECENT_COLOURS)

        const val KEY_ENABLED = "pip_enabled"
        const val KEY_FRONT_BIG = "pip_front_big"
        const val KEY_CORNER = "pip_corner"
        const val KEY_SIZE = "pip_size"
        const val KEY_LOOK = "pip_look"
        const val KEY_RECENT_COLOURS = "pip_recent_colours"
    }
}
