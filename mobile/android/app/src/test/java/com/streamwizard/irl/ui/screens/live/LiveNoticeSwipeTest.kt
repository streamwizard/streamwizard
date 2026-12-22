package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-377: a swipe hides a notice (it may cover the chat); it shows again once it changes or comes back. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
class LiveNoticeSwipeTest {
    @get:Rule val rule = createComposeRule()

    private val battery = TroubleBanner("Battery low", "12 % left. Plug in a charger.", tone = NoticeTone.WARN)
    private val hot = TroubleBanner("Phone is too hot", "Bitrate lowered.", tone = NoticeTone.ERROR)
    private var state by mutableStateOf<TroubleBanner?>(battery)
    private var timed by mutableStateOf<TroubleBanner?>(BACK_ONLINE_NOTICE)

    private fun show() = rule.setContent { StreamWizardTheme { LiveNoticeStack(state, timed) } }

    @Test
    fun `a swipe hides the state notice until another one shows or it comes back`() {
        show()
        rule.onNodeWithText("Battery low").performTouchInput { swipeLeft(startX = centerX, endX = centerX - 300f) }
        rule.onNodeWithText("Battery low").assertDoesNotExist()
        rule.onNodeWithText(BACK_ONLINE_NOTICE.title).assertExists()

        state = hot
        rule.onNodeWithText("Phone is too hot").assertExists()
        state = battery
        rule.onNodeWithText("Battery low").assertExists()

        rule.onNodeWithText("Battery low").performTouchInput { swipeRight(startX = centerX, endX = centerX + 300f) }
        state = null
        rule.waitForIdle()
        state = battery
        rule.onNodeWithText("Battery low").assertExists()
    }

    @Test
    fun `a swipe hides the timed notice, the state one stays`() {
        show()
        rule.onNodeWithText(BACK_ONLINE_NOTICE.title).performTouchInput { swipeRight(startX = centerX, endX = centerX + 300f) }
        rule.onNodeWithText(BACK_ONLINE_NOTICE.title).assertDoesNotExist()
        rule.onNodeWithText("Battery low").assertExists()
    }

    @Test
    fun `a short drag springs back`() {
        show()
        rule.onNodeWithText("Battery low").performTouchInput { swipeLeft(startX = centerX, endX = centerX - 20f) }
        rule.onNodeWithText("Battery low").assertExists()
    }

    @Test
    fun `TalkBack can dismiss a notice`() {
        show()
        // On the node TalkBack focuses, not a parent it never reaches.
        val action = rule.onNodeWithText("Battery low").fetchSemanticsNode().config[SemanticsActions.CustomActions].single { it.label == "Dismiss" }
        action.action()
        rule.onNodeWithText("Battery low").assertDoesNotExist()
    }
}
