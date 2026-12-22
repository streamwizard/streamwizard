package com.streamwizard.irl.settings

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.updateAndGet

/** Camera view settings (SWIRL-121), the temperature unit and the built-in chat. Off by default but the hide delay. */
data class LiveViewSettings(
    /** Rule-of-thirds lines and safe margins on the live preview (UI only, never in the stream). */
    val framingGuides: Boolean = false,
    /** Touch lock on the live screen while live; hold to unlock. */
    val touchLockWhileLive: Boolean = false,
    /** Temperatures in °F instead of °C (phone chip, home tile). */
    val fahrenheit: Boolean = false,
    /** Twitch chat on the live view (SWIRL-64; phone only). Off: no chat socket, no data. */
    val chat: Boolean = false,
    /** Clean mode (SWIRL-366/376): hide the controls this many seconds after the last touch while live; 0: never. */
    val hideControlsAfterS: Int = HIDE_CONTROLS_DEFAULT_S,
    /** The layout canvas (SWIRL-65) snaps a dragged overlay to the centre lines and frame edges. */
    val canvasSnap: Boolean = true,
) {
    companion object {
        const val HIDE_CONTROLS_DEFAULT_S = 10

        /** The offered delays; 0 is Off. */
        val HIDE_CONTROLS_CHOICES_S = listOf(5, 10, 20, 0)
    }
}

/**
 * The saved [LiveViewSettings], shared by the live and settings screens: a change shows on both at
 * once. Not secrets: plain app-private SharedPreferences ([sharedPreferences]).
 */
class LiveViewPrefs(load: () -> LiveViewSettings, private val save: (LiveViewSettings) -> Unit) {
    private val current = MutableStateFlow(load())
    val state: StateFlow<LiveViewSettings> = current.asStateFlow()

    fun update(change: (LiveViewSettings) -> LiveViewSettings) = save(current.updateAndGet(change))

    companion object {
        /** Shared with SWIRL-310's [SharedPreferencesScreenSettings] (other keys); Reset settings clears it. */
        const val FILE = SharedPreferencesScreenSettings.FILE
        private const val KEY_GUIDES = "framing_guides"
        private const val KEY_TOUCH_LOCK = "touch_lock_while_live"
        private const val KEY_FAHRENHEIT = "temperature_fahrenheit"
        private const val KEY_CHAT = "chat_on_live_view"
        private const val KEY_HIDE_CONTROLS = "hide_controls_after_s"
        private const val KEY_CANVAS_SNAP = "canvas_snap"

        /** App-private file [FILE] (MODE_PRIVATE); writes are asynchronous. */
        fun sharedPreferences(context: Context): LiveViewPrefs {
            val p = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
            return LiveViewPrefs(
                load = {
                    LiveViewSettings(
                        p.getBoolean(KEY_GUIDES, false), p.getBoolean(KEY_TOUCH_LOCK, false), p.getBoolean(KEY_FAHRENHEIT, false), p.getBoolean(KEY_CHAT, false),
                        p.getInt(KEY_HIDE_CONTROLS, LiveViewSettings.HIDE_CONTROLS_DEFAULT_S), p.getBoolean(KEY_CANVAS_SNAP, true),
                    )
                },
                save = {
                    p.edit().putBoolean(KEY_GUIDES, it.framingGuides).putBoolean(KEY_TOUCH_LOCK, it.touchLockWhileLive)
                        .putBoolean(KEY_FAHRENHEIT, it.fahrenheit).putBoolean(KEY_CHAT, it.chat)
                        .putInt(KEY_HIDE_CONTROLS, it.hideControlsAfterS).putBoolean(KEY_CANVAS_SNAP, it.canvasSnap).apply()
                },
            )
        }

        /** For the process only (tests, previews). */
        fun inMemory(): LiveViewPrefs {
            var saved = LiveViewSettings()
            return LiveViewPrefs({ saved }, { saved = it })
        }
    }
}
