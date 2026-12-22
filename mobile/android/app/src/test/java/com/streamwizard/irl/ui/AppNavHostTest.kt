package com.streamwizard.irl.ui

import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-365: Back on the stream screen while live asks first. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AppNavHostTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private fun pressBack() = rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }

    @Test
    fun `Back while live asks, Stay keeps the stream, Stop stops it`() {
        var stops = 0
        rule.setContent { StillLiveGuard(live = true) { stops++ } }
        pressBack()
        rule.onNodeWithText("You're still live").assertExists()
        rule.onNodeWithText("Stay").performClick()
        rule.onNodeWithText("You're still live").assertDoesNotExist()
        assertEquals(0, stops)
        pressBack()
        rule.onNodeWithText("Stop").performClick()
        assertEquals(1, stops)
        rule.onNodeWithText("You're still live").assertDoesNotExist()
    }

    @Test
    fun `Back while not live (or stopping) does not ask`() {
        var backs = 0
        // Added before the guard, so the guard's handler would win if it were on.
        rule.runOnUiThread {
            rule.activity.onBackPressedDispatcher.addCallback(rule.activity, object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    backs++
                }
            })
        }
        var live by mutableStateOf(true)
        rule.setContent { StillLiveGuard(live) {} }
        live = false
        rule.waitForIdle()
        pressBack()
        rule.onNodeWithText("You're still live").assertDoesNotExist()
        assertEquals("normal back", 1, backs)
    }
}
