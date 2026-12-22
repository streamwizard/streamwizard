package com.streamwizard.irl.ui

import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.stream.Diagnostics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-292. `testReleaseUnitTest` runs it against the release BuildConfig. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DevScreensTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    @Test
    fun offByDefaultOnlyInRelease() {
        assertEquals(BuildConfig.DEBUG, DevScreens.isOn(context))
    }

    @Test
    fun switchIsSavedAndDebugIsAlwaysOn() {
        DevScreens.set(context, true)
        assertTrue(DevScreens.isOn(context))
        DevScreens.set(context, false)
        assertEquals(BuildConfig.DEBUG, DevScreens.isOn(context))
    }

    @Test
    fun resetSettingsTurnsTheSwitchOff() {
        DevScreens.set(context, true)
        Diagnostics.resetSettings(context)
        assertEquals(BuildConfig.DEBUG, DevScreens.isOn(context))
    }
}
