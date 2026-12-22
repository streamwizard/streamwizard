package com.streamwizard.irl.stream

import android.content.Context

/**
 * SWIRL-441: privacy on, and the Cloud OBS scene from before it, kept across an app restart or a
 * crash. Not a setting: its own file, so Reset settings and the settings backup leave it alone,
 * and sign-out too. Main thread.
 */
interface PrivacyStore {
    /** The privacy cover is on (Starting soon is not privacy). */
    var on: Boolean

    /** The program scene when privacy went on; null: nothing to go back to. */
    var sceneBefore: String?

    /** Privacy is off, the way back from this privacy scene is not made yet (socket down); null: none pending. */
    var restoreFrom: String?
}

class InMemoryPrivacyStore(
    override var on: Boolean = false,
    override var sceneBefore: String? = null,
    override var restoreFrom: String? = null,
) : PrivacyStore

/**
 * Written with apply(): in memory at once, on disk a few ms later, in order, and flushed by the
 * framework when an activity pauses or a service stops. A commit() off the main thread leaves the
 * same window before a kill, and two quick taps could land out of order.
 */
class SharedPreferencesPrivacyStore(context: Context) : PrivacyStore {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override var on: Boolean
        get() = prefs.getBoolean(KEY_ON, false)
        set(v) = prefs.edit().putBoolean(KEY_ON, v).apply()

    override var sceneBefore: String?
        get() = prefs.getString(KEY_BEFORE, null)
        set(v) = prefs.edit().putString(KEY_BEFORE, v).apply()

    override var restoreFrom: String?
        get() = prefs.getString(KEY_RESTORE_FROM, null)
        set(v) = prefs.edit().putString(KEY_RESTORE_FROM, v).apply()

    companion object {
        /** Not in Diagnostics.resetSettings nor in SettingsBackup. */
        const val FILE = "swirl_privacy"
        private const val KEY_ON = "on"
        private const val KEY_BEFORE = "scene_before"
        private const val KEY_RESTORE_FROM = "restore_from"
    }
}
