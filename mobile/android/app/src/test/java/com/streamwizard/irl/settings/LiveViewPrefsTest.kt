package com.streamwizard.irl.settings

import android.content.Context
import androidx.core.content.edit
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-121: framing guides and touch lock survive a restart (a new store) and a reset. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LiveViewPrefsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun `both off by default`() {
        assertEquals(LiveViewSettings(false, false), LiveViewPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `a change shows at once and loads after a restart`() {
        val prefs = LiveViewPrefs.sharedPreferences(context)
        prefs.update { it.copy(framingGuides = true) }
        assertEquals(LiveViewSettings(framingGuides = true), prefs.state.value)
        prefs.update { it.copy(touchLockWhileLive = true) }
        assertEquals(LiveViewSettings(true, true), LiveViewPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `hide controls after defaults to ten seconds and keeps Off`() {
        assertEquals(10, LiveViewPrefs.sharedPreferences(context).state.value.hideControlsAfterS)
        LiveViewPrefs.sharedPreferences(context).update { it.copy(hideControlsAfterS = 0) }
        assertEquals(0, LiveViewPrefs.sharedPreferences(context).state.value.hideControlsAfterS)
    }

    @Test
    fun `a cleared file loads the defaults`() {
        LiveViewPrefs.sharedPreferences(context).update { LiveViewSettings(true, true) }
        context.getSharedPreferences(LiveViewPrefs.FILE, Context.MODE_PRIVATE).edit(commit = true) { clear() }
        assertEquals(LiveViewSettings(), LiveViewPrefs.sharedPreferences(context).state.value)
    }
}
