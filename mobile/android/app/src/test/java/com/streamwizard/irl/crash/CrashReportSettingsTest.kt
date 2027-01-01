package com.streamwizard.irl.crash

import android.content.Context
import com.streamwizard.irl.stream.Diagnostics
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class CrashReportSettingsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun `crash reports are on by default, and reset settings keeps a no`() {
        assertTrue(CrashReportSettings.isOn(context))
        CrashReporting.setOn(context, false)
        assertFalse(CrashReportSettings.isOn(context))
        Diagnostics.resetSettings(context)
        assertFalse(CrashReportSettings.isOn(context))
        CrashReporting.setOn(context, true)
        assertTrue(CrashReportSettings.isOn(context))
    }
}
