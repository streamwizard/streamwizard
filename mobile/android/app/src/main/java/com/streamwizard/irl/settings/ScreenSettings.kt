package com.streamwizard.irl.settings

import android.content.Context
import androidx.core.content.edit

/** Settings > Screen (SWIRL-310): keep the screen on while a camera view is open. On by default. */
interface ScreenSettings {
    var keepScreenOn: Boolean
}

/** App-private SharedPreferences file [FILE]; Reset settings (SWIRL-126) clears it. */
class SharedPreferencesScreenSettings(context: Context) : ScreenSettings {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override var keepScreenOn: Boolean
        get() = prefs.getBoolean(KEY_KEEP_SCREEN_ON, true)
        set(value) = prefs.edit { putBoolean(KEY_KEEP_SCREEN_ON, value) }

    companion object {
        const val FILE = "screen_settings"
        private const val KEY_KEEP_SCREEN_ON = "keep_screen_on"
    }
}
