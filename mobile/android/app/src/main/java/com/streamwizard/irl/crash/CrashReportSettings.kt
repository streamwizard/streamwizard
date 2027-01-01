package com.streamwizard.irl.crash

import android.content.Context
import androidx.core.content.edit

/**
 * Settings > Account > Send crash reports (SW-1186). On by default. Its own file: Reset settings
 * must not turn it on again for somebody who said no, so `Diagnostics.resetSettings` leaves it alone.
 */
object CrashReportSettings {
    const val FILE = "crash_reports"
    private const val KEY_SEND = "send"

    fun isOn(context: Context): Boolean = prefs(context).getBoolean(KEY_SEND, true)

    /** Written at once: the app may crash right after the tap. */
    fun set(context: Context, on: Boolean) = prefs(context).edit(commit = true) { putBoolean(KEY_SEND, on) }

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
