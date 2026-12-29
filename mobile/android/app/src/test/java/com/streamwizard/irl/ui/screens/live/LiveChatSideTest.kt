package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.Dp
import com.streamwizard.irl.chat.ChatConnection
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-437: the chat on the right sits left of the rail and above the mic meter, under the rail's hint; Left stays bottom start. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
class LiveChatSideTest {
    @get:Rule val rule = createComposeRule()

    private val lines = List(50) { ChatLine("m$it", ChatLineKind.MESSAGE, "u", "Alice", null, "message $it") }
    private val hint = RailHint()

    /** [large]: the chat as after the rail's chat button. */
    private fun show(right: Boolean, large: Boolean = false, hideMs: Long = 0) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = previewState(trouble = false),
                health = PhoneHealth(64, 38.0),
                zoom = "1.0x",
                canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                overlay = {},
                hideControlsAfterMs = hideMs,
                hint = hint,
                chat = { locked, big -> LiveChatPanel(lines, ChatConnection.CONNECTED, locked, large = big || large) },
                chatRight = right,
            ) { Box(Modifier.matchParentSize()) }
        }
    }

    private fun chat(): Rect = rule.onNodeWithContentDescription("Chat messages").fetchSemanticsNode().boundsInRoot
    private fun root(): Rect = rule.onRoot().fetchSemanticsNode().boundsInRoot
    private fun dp(v: Dp) = with(rule.density) { v.toPx() }

    @Test
    fun `right puts the chat left of the rail and above the mic meter row`() {
        show(right = true)
        val chat = chat()
        val railStart = root().right - dp(LIVE_EDGE + RAIL_WIDTH)
        assertTrue("chat $chat runs under the rail at $railStart", chat.right <= railStart)
        assertTrue("chat $chat not on the right half", chat.left > root().width / 2)
        assertTrue("chat $chat reaches the mic meter row", chat.bottom <= root().bottom - dp(RAIL_HINT_BOTTOM))
    }

    @Test
    fun `right keeps the rail's hint above the chat, not over it`() {
        show(right = true)
        hint.show("Hold to stop")
        rule.waitForIdle()
        val note = rule.onNodeWithText("Hold to stop").fetchSemanticsNode().boundsInRoot
        assertTrue("hint $note over chat ${chat()}", note.bottom <= chat().top)
    }

    @Test
    fun `a large chat on the right keeps the hint above it and on the screen`() {
        show(right = true, large = true)
        hint.show("Hold to stop")
        rule.waitForIdle()
        val note = rule.onNodeWithText("Hold to stop").fetchSemanticsNode().boundsInRoot
        assertTrue("hint $note over chat ${chat()}", note.bottom <= chat().top)
        assertTrue("hint $note off the screen", note.top >= 0f)
    }

    @Test
    fun `in clean mode a drag on the right chat scrolls it and does not wake the controls`() {
        show(right = true, hideMs = CLEAN_AFTER_MS)
        rule.mainClock.advanceTimeBy(CLEAN_AFTER_MS + 500)
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithContentDescription("More buttons").fetchSemanticsNodes().isEmpty())
        rule.onNodeWithContentDescription("Chat messages").performTouchInput { swipeDown() }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        assertTrue("woke the controls", rule.onAllNodesWithContentDescription("More buttons").fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun `right still scrolls and offers the jump to new messages`() {
        show(right = true)
        rule.onNodeWithContentDescription("Chat messages").performTouchInput { swipeDown() }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
    }

    @Test
    fun `left keeps the chat at the bottom start`() {
        show(right = false)
        val chat = chat()
        assertTrue("chat $chat not at the start", chat.left < dp(LIVE_EDGE) * 2)
    }
}
