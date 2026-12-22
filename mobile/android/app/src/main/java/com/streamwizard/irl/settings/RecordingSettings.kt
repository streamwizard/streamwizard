package com.streamwizard.irl.settings

import android.content.Context
import androidx.core.content.edit

/** Settings > Video > "Record on the phone" (SWIRL-122): every live stream is also saved as MP4. Off by default. */
interface RecordingSettings {
    var recordOnPhone: Boolean
}

/** App-private SharedPreferences file [FILE]; Reset settings (SWIRL-126) clears it. */
class SharedPreferencesRecordingSettings(context: Context) : RecordingSettings {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override var recordOnPhone: Boolean
        get() = prefs.getBoolean(KEY_RECORD_ON_PHONE, false)
        set(value) = prefs.edit { putBoolean(KEY_RECORD_ON_PHONE, value) }

    companion object {
        const val FILE = "recording_settings"
        private const val KEY_RECORD_ON_PHONE = "record_on_phone"
    }
}
