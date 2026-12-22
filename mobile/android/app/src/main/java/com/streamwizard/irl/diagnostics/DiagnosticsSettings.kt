package com.streamwizard.irl.diagnostics

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * "Record diagnostics" (SWIRL-497), Settings > Account: off by default, saved. Off: the app keeps
 * only its event log, as before. On: [DiagnosticsRecorder] keeps app logs, cell lines and crash
 * traces on the phone. Nothing leaves the phone until the user sends it from the confirm screen.
 * Not part of Reset settings: turning it off deletes files, so only the switch does that.
 */
class DiagnosticsSettings(private val prefs: SharedPreferences) {
    private val _record = MutableStateFlow(prefs.getBoolean(KEY_RECORD, false))
    val record: StateFlow<Boolean> = _record.asStateFlow()

    fun setRecord(on: Boolean) {
        prefs.edit { putBoolean(KEY_RECORD, on) }
        _record.value = on
    }

    companion object {
        const val FILE = "swirl_diagnostics"
        const val KEY_RECORD = "record"

        fun of(context: Context) = DiagnosticsSettings(context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE))
    }
}

/** Developer switch "Big files in diagnostics" (SWIRL-497): adds the frame trace row. Not saved, like the other debug switches. */
object DiagnosticsBigFiles {
    @Volatile
    var on: Boolean = false
}
