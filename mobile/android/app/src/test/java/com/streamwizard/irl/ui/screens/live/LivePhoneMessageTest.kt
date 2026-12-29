package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
import androidx.compose.ui.unit.Density
import com.streamwizard.irl.phone.PhoneMessage
import com.streamwizard.irl.phone.PhoneMessages
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A workflow's message on a small phone with big text: it fits, a tap closes it, not behind the lock. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w640dp-h320dp-land")
class LivePhoneMessageTest {
    @get:Rule
    val rule = createComposeRule()
    private val messages = PhoneMessages(CoroutineScope(Dispatchers.Main.immediate)) {}
    private val locked = mutableStateOf(false)
    private val open = mutableStateOf(true)

    private fun show(text: String) {
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) {
                StreamWizardTheme { Box(Modifier.fillMaxSize()) { if (open.value) LivePhoneMessage(messages, locked.value) } }
            }
        }
        rule.runOnIdle {
            assertTrue(messages.liveShown)
            messages.show(PhoneMessage(text, 60))
        }
        rule.waitForIdle()
    }

    @Test
    fun `the longest message fits beside the rail and closes with a tap`() {
        val text = "Drink some water! ".repeat(27).trim()
        show(text)
        val box = rule.onNodeWithText(text).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val dp = rule.density.density
        assertTrue("$box in $root", box.left >= 96 * dp && box.right <= root.right - 96 * dp && box.top >= 0 && box.bottom <= root.bottom)
        rule.onNodeWithText(text).performTouchInput { click() }
        rule.runOnIdle { assertNull(messages.current.value) }
    }

    @Test
    fun `locked, a tap leaves it`() {
        locked.value = true
        show("Hi")
        rule.onNodeWithText("Hi").assertIsDisplayed().performTouchInput { click() }
        rule.runOnIdle { assertEquals("Hi", messages.current.value?.text) }
    }

    @Test
    fun `without the live view messages go to the notification`() {
        show("Hi")
        open.value = false
        rule.runOnIdle { assertFalse(messages.liveShown) }
    }
}
