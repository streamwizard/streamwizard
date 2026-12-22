package com.streamwizard.irl.media.camera

import android.content.Context
import androidx.core.content.edit
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-435: the volume keys choice replaced a switch; a phone with the old switch keeps its choice. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CameraSettingsTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val prefs get() = context.getSharedPreferences(SharedPreferencesCameraSettings.FILE_NAME, Context.MODE_PRIVATE)

    @Before
    fun clear() = prefs.edit(commit = true) { clear() }

    @Test
    fun `the old switch on loads as zoom, off as off`() {
        prefs.edit(commit = true) { putBoolean("volume_keys_zoom", true) }
        assertEquals(VolumeKeyAction.ZOOM, SharedPreferencesCameraSettings(context).load().volumeKeys)
        prefs.edit(commit = true) { putBoolean("volume_keys_zoom", false) }
        assertEquals(VolumeKeyAction.OFF, SharedPreferencesCameraSettings(context).load().volumeKeys)
    }

    @Test
    fun `a saved choice loads back and wins over the old switch`() {
        prefs.edit(commit = true) { putBoolean("volume_keys_zoom", true) }
        val store = SharedPreferencesCameraSettings(context)
        store.save(store.load().copy(volumeKeys = VolumeKeyAction.FLIP))
        assertEquals(VolumeKeyAction.FLIP, SharedPreferencesCameraSettings(context).load().volumeKeys)
    }
}
