package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.chat.ChatConnection
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-367: the chat panel follows new lines at the newest, and stops while the streamer reads back (SWIRL-385: for a minute at most). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
class ChatHistoryTest {
    @get:Rule val rule = createComposeRule()

    private fun line(i: Int) = ChatLine("m$i", ChatLineKind.MESSAGE, "u", "Alice", null, "message $i")

    private val lines = mutableStateOf(List(50) { line(it) })

    private val locked = mutableStateOf(false)

    // The panel the live view shows, at most a third of the 384 dp screen high; in a box, as the root's constraints are exact.
    private fun show() = rule.setContent {
        StreamWizardTheme(darkTheme = true) { Box { LiveChatPanel(lines.value, ChatConnection.CONNECTED, locked.value) } }
    }

    private fun add(i: Int) {
        lines.value = lines.value + line(i)
        rule.waitForIdle()
    }

    @Test
    fun `at the newest line, a new line shows and no button`() {
        show()
        add(50)
        add(51)
        rule.onNodeWithText("Alice: message 51").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `scrolled back, new lines do not move the list, and the button jumps to the newest and follows again`() {
        show()
        // Reversed list: index 40 is message 9.
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        add(50)
        rule.onNodeWithText("Alice: message 9").assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to new messages").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 50").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
        add(51)
        rule.onNodeWithText("Alice: message 51").assertIsDisplayed()
    }

    @Test
    fun `scrolled back, a busy chat pauses and the line on screen stays even when the feed drops it`() {
        show()
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        // As the feed does: at most 200 lines, so message 9 leaves the live list.
        lines.value = (lines.value + List(250) { line(50 + it) }).takeLast(200)
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 9").assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to new messages").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 299").assertIsDisplayed()
    }

    @Test
    fun `a touch at the newest line that ends where it started keeps following, also when lines came during it`() {
        show()
        val history = rule.onNodeWithContentDescription("Chat messages")
        // Slow, small drag past the touch slop and back: no fling, the newest line stays on screen.
        history.performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(0f, 10f), delayMillis = 50) }
        }
        add(50)
        history.performTouchInput {
            repeat(4) { moveBy(Offset(0f, -10f), delayMillis = 50) }
            up()
        }
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 50").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `scrolled back inside a newest line taller than the panel, the list stays there`() {
        lines.value = List(49) { line(it) } + ChatLine("long", ChatLineKind.MESSAGE, "u", "Bob", null, "word ".repeat(100).trim())
        show()
        val history = rule.onNodeWithContentDescription("Chat messages")
        // Slow, small drag toward the start of the long line: no fling, still inside it.
        history.performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(0f, 10f), delayMillis = 50) }
            up()
        }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
    }

    // SWIRL-385: a pause by accident (a nudge, then the phone on a gimbal) must not freeze the chat for the walk.
    @Test
    fun `paused with no scroll for a minute, it follows again by itself`() {
        show()
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false
        add(50)
        rule.mainClock.advanceTimeBy(59_000)
        rule.onNodeWithText("Alice: message 9").assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        rule.mainClock.advanceTimeBy(2_000)
        rule.onNodeWithText("Alice: message 50").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `a scroll while paused starts the minute again`() {
        show()
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false
        rule.mainClock.advanceTimeBy(50_000)
        rule.mainClock.autoAdvance = true
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(35)
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false
        rule.mainClock.advanceTimeBy(30_000)
        rule.onNodeWithText("Alice: message 14").assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        rule.mainClock.advanceTimeBy(32_000)
        rule.onNodeWithText("Alice: message 49").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `a finger still on the list after a minute is not pulled away, and its lift starts the minute`() {
        show()
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        val history = rule.onNodeWithContentDescription("Chat messages")
        history.performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(0f, 10f), delayMillis = 50) }
        }
        rule.mainClock.autoAdvance = false
        rule.mainClock.advanceTimeBy(61_000)
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        history.performTouchInput { up() }
        rule.mainClock.advanceTimeBy(59_000)
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        rule.mainClock.advanceTimeBy(2_000)
        rule.onNodeWithText("Alice: message 49").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `a lock while scrolled back jumps to the newest line and follows, with no button`() {
        show()
        rule.onNodeWithContentDescription("Chat messages").performScrollToIndex(40)
        rule.waitForIdle()
        add(50)
        locked.value = true
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 50").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
        add(51)
        rule.onNodeWithText("Alice: message 51").assertIsDisplayed()
        // Unlocked again: the scrolling list, at the newest line and following.
        locked.value = false
        rule.waitForIdle()
        rule.onNodeWithText("Alice: message 51").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
        add(52)
        rule.onNodeWithText("Alice: message 52").assertIsDisplayed()
        rule.onAllNodesWithContentDescription("Jump to new messages").assertCountEquals(0)
    }

    @Test
    fun `a few lines make a small panel, a full chat stops at a third of the screen`() {
        lines.value = List(2) { line(it) }
        show()
        val small = rule.onNodeWithContentDescription("Chat messages").fetchSemanticsNode().size.height
        lines.value = List(50) { line(it) }
        rule.waitForIdle()
        val full = rule.onNodeWithContentDescription("Chat messages").fetchSemanticsNode().size.height
        val third = with(rule.density) { 128.dp.toPx() }
        assertTrue("small $small, full $full", small < full && full == third.toInt())
    }

    @Test
    fun `after a scroll it follows at the newest, or when it followed and ended no higher than it started`() {
        assertTrue(followsAfterScroll(following = false, startIndex = 3, firstVisible = 0, offset = 40, atNewest = true))
        assertTrue(followsAfterScroll(following = true, startIndex = 2, firstVisible = 2, offset = 0, atNewest = false))
        assertTrue(followsAfterScroll(following = true, startIndex = 2, firstVisible = 1, offset = 30, atNewest = false))
        assertFalse(followsAfterScroll(following = true, startIndex = 2, firstVisible = 3, offset = 0, atNewest = false))
        assertFalse("up inside the old newest line", followsAfterScroll(following = true, startIndex = 2, firstVisible = 2, offset = 30, atNewest = false))
        assertFalse("up inside a tall newest line", followsAfterScroll(following = true, startIndex = 0, firstVisible = 0, offset = 30, atNewest = false))
        assertFalse(followsAfterScroll(following = false, startIndex = 2, firstVisible = 2, offset = 0, atNewest = false))
        assertFalse("the old newest line is gone", followsAfterScroll(following = true, startIndex = -1, firstVisible = 0, offset = 0, atNewest = false))
    }
}
