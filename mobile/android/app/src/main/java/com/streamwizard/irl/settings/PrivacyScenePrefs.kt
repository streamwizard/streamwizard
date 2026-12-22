package com.streamwizard.irl.settings

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** The Cloud OBS scene the privacy button switches to (SWIRL-51, §7.2 layer 2); the name is for display only. */
data class PrivacySceneChoice(val uuid: String, val name: String)

/**
 * The saved [PrivacySceneChoice], default none; shared by the settings screen and the privacy hold.
 * Not a secret: plain app-private SharedPreferences ([sharedPreferences]).
 */
class PrivacyScenePrefs(load: () -> PrivacySceneChoice?, private val save: (PrivacySceneChoice?) -> Unit) {
    private val current = MutableStateFlow(load())
    val state: StateFlow<PrivacySceneChoice?> = current.asStateFlow()

    fun set(choice: PrivacySceneChoice?) {
        current.value = choice
        save(choice)
    }

    companion object {
        /** Shared with [LiveViewPrefs] (other keys); Reset settings clears it. */
        private const val FILE = SharedPreferencesScreenSettings.FILE
        private const val KEY_UUID = "privacy_scene_uuid"
        private const val KEY_NAME = "privacy_scene_name"

        fun sharedPreferences(context: Context): PrivacyScenePrefs {
            val p = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
            return PrivacyScenePrefs(
                load = { p.getString(KEY_UUID, null)?.let { PrivacySceneChoice(it, p.getString(KEY_NAME, null).orEmpty()) } },
                save = { c -> p.edit().putString(KEY_UUID, c?.uuid).putString(KEY_NAME, c?.name).apply() },
            )
        }
    }
}
