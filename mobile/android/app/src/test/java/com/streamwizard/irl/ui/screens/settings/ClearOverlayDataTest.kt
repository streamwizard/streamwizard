package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-389: "Clear web overlay logins and data" asks first and is off while live, with the reason shown. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ClearOverlayDataTest {
    @get:Rule
    val rule = createComposeRule()

    private var clears = 0
    private var live by mutableStateOf(false)

    private fun show() {
        rule.setContent { Column { ClearOverlayDataGroup(live) { clears++ } } }
    }

    private fun clearButton() = rule.onNode(hasText("Clear") and hasClickAction() and hasAnyAncestor(isDialog()))

    @Test
    fun asksBeforeClearing() {
        show()
        rule.onNodeWithText(CLEAR_OVERLAY_DATA).performClick()
        rule.onNodeWithText("Cancel").performClick()
        assertEquals(0, clears)
        rule.onNodeWithText(CLEAR_OVERLAY_DATA).performClick()
        clearButton().performClick()
        rule.waitForIdle()
        assertEquals(1, clears)
        rule.onNode(isDialog()).assertDoesNotExist()
    }

    @Test
    fun offWhileLiveWithReason() {
        live = true
        show()
        rule.onNodeWithText(CLEAR_OVERLAY_DATA_LIVE).assertIsDisplayed()
        rule.onNodeWithText(CLEAR_OVERLAY_DATA).performClick()
        rule.onNode(isDialog()).assertDoesNotExist()
        assertEquals(0, clears)
    }

    @Test
    fun goingLiveClosesTheDialog() {
        show()
        rule.onNodeWithText(CLEAR_OVERLAY_DATA).performClick()
        clearButton().assertIsDisplayed()
        live = true
        rule.waitForIdle()
        rule.onNode(isDialog()).assertDoesNotExist()
        live = false
        rule.waitForIdle()
        // Not reopened after the stream ends: the user must tap again.
        rule.onNode(isDialog()).assertDoesNotExist()
        assertEquals(0, clears)
    }
}
