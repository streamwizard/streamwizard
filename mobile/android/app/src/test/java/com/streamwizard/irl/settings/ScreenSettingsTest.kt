package com.streamwizard.irl.settings

import android.content.Context
import com.streamwizard.irl.stream.Diagnostics
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class ScreenSettingsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun `keep screen on defaults to on, is saved, and reset settings clears it`() {
        val s = SharedPreferencesScreenSettings(context)
        assertTrue(s.keepScreenOn)
        s.keepScreenOn = false
        assertFalse(SharedPreferencesScreenSettings(context).keepScreenOn)
        Diagnostics.resetSettings(context)
        assertTrue(SharedPreferencesScreenSettings(context).keepScreenOn)
    }
}
