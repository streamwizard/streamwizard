package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w891dp-h411dp-land")
class LiveSheetTest {
    @get:Rule val rule = createComposeRule()

    private val value = mutableStateOf<String?>("first")
    private var closes = 0

    private fun show() = rule.setContent {
        StreamWizardTheme {
            Box(Modifier.fillMaxSize()) {
                LiveSheet(value.value, "Sheet", onClose = { closes++; value.value = null }, SheetAnchor.BottomStart) { Text(it) }
            }
        }
    }

    @Test
    fun `a new value reaches the open sheet`() {
        show()
        rule.onNodeWithText("first").assertExists()
        value.value = "second"
        rule.onNodeWithText("second").assertExists()
    }

    @Test
    fun `a tap inside stays open, a tap on the scrim closes`() {
        show()
        rule.onNodeWithText("first").performTouchInput { click() }
        assertEquals(0, closes)
        // Top centre: scrim, away from the sheet at the bottom start and the rail gap at the end.
        rule.onRoot().performTouchInput { click(Offset(centerX, 40f)) }
        assertEquals(1, closes)
        rule.onNodeWithText("first").assertDoesNotExist()
    }

    @Test
    fun `the link sheet shows the auto-grow line and a disabled reset only when on`() {
        val delay = mutableStateOf<String?>(null)
        rule.setContent { StreamWizardTheme { Box(Modifier.fillMaxSize()) { LiveSheet(FakeLinkHealth.rows, "Link details", {}, SheetAnchor.BottomStart) { LinkDetails(it, delay.value) } } } }
        rule.onNodeWithText("Back to normal delay").assertDoesNotExist()
        delay.value = "Delay 2 s · can grow to 10 s"
        rule.onNodeWithText("Delay 2 s · can grow to 10 s").assertExists()
        rule.onNodeWithText("Back to normal delay").assertExists().assertIsNotEnabled()
    }

    @Test
    fun `the X closes`() {
        show()
        rule.onNodeWithContentDescription("Close").performClick()
        assertEquals(1, closes)
    }
}
