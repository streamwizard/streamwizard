package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.swipeDown
import com.streamwizard.irl.chat.ChatConnection
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-366/376: clean mode hides the controls after the set delay without a touch while streaming; the MIC MUTED pill. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
class LiveCleanModeTest {
    @get:Rule val rule = createComposeRule()

    private val state = mutableStateOf(previewState(trouble = false))
    private var previewTaps = 0
    private var settingsTaps = 0

    private fun show(
        touchLock: Boolean = false,
        hideMs: Long = CLEAN_AFTER_MS,
        overlay: @Composable BoxScope.() -> Unit = { Text("mic meter") },
        chat: @Composable (locked: Boolean, large: Boolean) -> Unit = { _, _ -> },
    ) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = state.value,
                health = PhoneHealth(64, 38.0),
                zoom = "1.0x",
                canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = { settingsTaps++ },
                overlay = overlay,
                touchLock = touchLock,
                hideControlsAfterMs = hideMs,
                chat = chat,
            ) {
                Box(Modifier.matchParentSize().pointerInput(Unit) { detectTapGestures { previewTaps++ } })
            }
        }
    }

    private fun controlsShown() = rule.onAllNodesWithContentDescription("Settings").fetchSemanticsNodes().isNotEmpty()

    private fun tapMiddle() {
        rule.onRoot().performTouchInput { click(center) }
        rule.waitForIdle()
    }

    private fun idle(ms: Long) {
        rule.mainClock.advanceTimeBy(ms)
        rule.waitForIdle()
    }

    @Test
    fun `clean mode only while streaming, unlocked, with no sheet and no TalkBack`() {
        assertTrue(cleanModeAllowed(streaming = true, locked = false, sheetOpen = false, touchExploration = false))
        assertFalse(cleanModeAllowed(streaming = false, locked = false, sheetOpen = false, touchExploration = false))
        assertFalse(cleanModeAllowed(streaming = true, locked = true, sheetOpen = false, touchExploration = false))
        assertFalse(cleanModeAllowed(streaming = true, locked = false, sheetOpen = true, touchExploration = false))
        assertFalse(cleanModeAllowed(streaming = true, locked = false, sheetOpen = false, touchExploration = true))
    }

    @Test
    fun `the delay without a touch hides the controls and keeps LIVE and the key plates, a tap only wakes them`() {
        show()
        assertTrue(controlsShown())
        idle(CLEAN_AFTER_MS + 500)

        listOf("No mic: tap to fix", "Settings", "Stop stream, hold to stop").forEach { rule.onNodeWithContentDescription(it).assertDoesNotExist() }
        // The links plate, the mic meter and the battery stay (SWIRL-376); the links plate opens nothing then.
        rule.onAllNodes(hasContentDescription("of 3 bars", substring = true)).assertCountEquals(2)
        rule.onNode(SemanticsMatcher("opens link details") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Link details" }).assertDoesNotExist()
        rule.onNodeWithText("mic meter").assertExists()
        rule.onNodeWithText("64 %").assertExists()
        rule.onNodeWithText("1.0x").assertDoesNotExist()
        rule.onNodeWithText("1:24:07").assertExists()
        rule.onNodeWithText("fps", substring = true).assertDoesNotExist() // the info line

        tapMiddle()
        assertEquals("the waking tap reached the preview", 0, previewTaps)
        assertTrue(controlsShown())
        rule.onNodeWithContentDescription("of 3 bars", substring = true).assertExists()
        tapMiddle()
        assertEquals(1, previewTaps)
    }

    @Test
    fun `a touch restarts the delay`() {
        show()
        idle(CLEAN_AFTER_MS - 1_000)
        tapMiddle()
        idle(CLEAN_AFTER_MS - 1_000)
        assertTrue(controlsShown())
        idle(1_500)
        assertFalse(controlsShown())
    }

    @Test
    fun `no clean mode before live`() {
        state.value = LiveState(stream = StreamState(phase = StreamPhase.IDLE), cameraGranted = true, micGranted = true, keyStatus = KeyStatus.READY)
        show()
        idle(CLEAN_AFTER_MS * 2)
        assertTrue(controlsShown())
    }

    @Test
    fun `MIC MUTED shows while the mic is muted, also in clean mode`() {
        show()
        rule.onNodeWithContentDescription("Microphone muted").assertDoesNotExist()
        state.value = state.value.copy(stream = state.value.stream.copy(micMuted = true))
        rule.onNodeWithContentDescription("Microphone muted").assertExists()
        idle(CLEAN_AFTER_MS + 500)
        rule.onNodeWithContentDescription("Microphone muted").assertExists()
        state.value = state.value.copy(stream = state.value.stream.copy(micMuted = false))
        rule.onNodeWithContentDescription("Microphone muted").assertDoesNotExist()
    }

    @Test
    fun `the default hides at ten seconds, not at nine point nine`() {
        show()
        idle(9_900)
        assertTrue(controlsShown())
        idle(100)
        assertFalse(controlsShown())
    }

    @Test
    fun `the hide delay follows the setting`() {
        val delay = mutableStateOf(5_000L)
        rule.setContent {
            StreamWizardTheme {
                LiveLayout(
                    state = state.value, health = null, canFlip = true, onFlip = {}, torchSupported = false, torchOn = false, onToggleTorch = {},
                    onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {}, hideControlsAfterMs = delay.value,
                ) {}
            }
        }
        for (ms in listOf(5_000L, 10_000L, 20_000L)) {
            delay.value = ms
            tapMiddle()
            // The waking tap's fade-in runs the test clock on a little: half a second either side.
            idle(ms - 500)
            assertTrue("hidden before $ms ms", controlsShown())
            idle(1_000)
            assertFalse("not hidden at $ms ms", controlsShown())
        }
        // Off: never.
        delay.value = 0
        rule.waitForIdle()
        assertTrue(controlsShown())
        idle(120_000)
        assertTrue(controlsShown())
    }

    private fun clickLabelled(label: String) = SemanticsMatcher(label) { it.config.getOrNull(SemanticsActions.OnClick)?.label == label }

    /** The tap catcher (with its wake action) is there only in clean mode. */
    private fun cleanOn() = rule.onAllNodes(clickLabelled(SHOW_CONTROLS)).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun `no clean mode while locked`() {
        show(touchLock = true)
        idle(CLEAN_AFTER_MS + 1_000)
        assertFalse(cleanOn())
        rule.onNodeWithText("fps", substring = true).assertExists()
    }

    @Test
    fun `no clean mode under the open links sheet`() {
        show()
        rule.onNode(clickLabelled("Link details")).performSemanticsAction(SemanticsActions.OnClick)
        idle(CLEAN_AFTER_MS + 1_000)
        assertFalse(cleanOn())
    }

    @Test
    fun `no clean mode under a sheet open in the overlay slot`() {
        // Stands in for the audio sheet, which LiveAudio.kt opens there.
        show(overlay = { LiveSheet("open", "Audio settings", onClose = {}, SheetAnchor.BottomCenter) { Text("panel") } })
        idle(CLEAN_AFTER_MS + 1_000)
        assertFalse(cleanOn())
    }

    @Test
    fun `no clean mode during a held touch, the five seconds start at the last up`() {
        show()
        // waitForIdle after each touch: the frame a phone draws at once, before the clock runs on.
        rule.onRoot().performTouchInput { down(center) }
        rule.waitForIdle()
        idle(CLEAN_AFTER_MS + 1_000)
        assertFalse(cleanOn())
        rule.onRoot().performTouchInput { up() }
        rule.waitForIdle()
        idle(CLEAN_AFTER_MS - 1_000)
        assertFalse(cleanOn())
        idle(1_500)
        assertTrue(cleanOn())
    }

    @Test
    fun `a second finger on a hidden button while waking presses nothing`() {
        show()
        val settings = rule.onNodeWithContentDescription("Settings").fetchSemanticsNode().boundsInRoot.center
        idle(CLEAN_AFTER_MS + 500)
        assertTrue(cleanOn())
        rule.onRoot().performTouchInput { down(0, center) }
        rule.waitForIdle()
        rule.onRoot().performTouchInput { down(1, settings) }
        rule.waitForIdle()
        rule.onRoot().performTouchInput {
            up(1)
            up(0)
        }
        rule.waitForIdle()
        assertEquals(0, settingsTaps)
        assertEquals(0, previewTaps)
        assertTrue(controlsShown())
    }

    private val chatLines = List(50) { ChatLine("m$it", ChatLineKind.MESSAGE, "u", "Alice", null, "message $it") }

    private fun showWithChat() = show(chat = { locked, _ -> LiveChatPanel(chatLines, ChatConnection.CONNECTED, locked) })

    @Test
    fun `in clean mode a drag on the chat scrolls it and does not wake the controls`() {
        showWithChat()
        idle(CLEAN_AFTER_MS + 500)
        assertTrue(cleanOn())
        rule.onNodeWithContentDescription("Chat messages").performTouchInput { swipeDown() }
        rule.waitForIdle()
        // Scrolled back: the list paused.
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        assertTrue("woke the controls", cleanOn())
        assertFalse(controlsShown())
        assertEquals(0, previewTaps)
    }

    @Test
    fun `in clean mode a tap outside the chat wakes, also with another finger on the chat`() {
        showWithChat()
        idle(CLEAN_AFTER_MS + 500)
        val chat = rule.onNodeWithContentDescription("Chat messages").fetchSemanticsNode().boundsInRoot.center
        rule.onRoot().performTouchInput { down(0, chat) }
        rule.waitForIdle()
        rule.onRoot().performTouchInput { down(1, center) }
        rule.waitForIdle()
        rule.onRoot().performTouchInput {
            up(1)
            up(0)
        }
        rule.waitForIdle()
        assertTrue(controlsShown())
        idle(CLEAN_AFTER_MS + 500)
        tapMiddle()
        assertTrue(controlsShown())
        assertEquals(0, previewTaps)
    }

    @Test
    fun `in clean mode the hidden links plate takes no tap`() {
        showWithChat()
        val links = rule.onNode(clickLabelled("Link details")).fetchSemanticsNode().boundsInRoot.center
        idle(CLEAN_AFTER_MS + 500)
        rule.onRoot().performTouchInput { click(links) }
        rule.waitForIdle()
        assertTrue("woke the controls", controlsShown())
        rule.onAllNodesWithText("Link details").assertCountEquals(0)
    }

    @Test
    fun `the wake action shows the controls`() {
        show()
        idle(CLEAN_AFTER_MS + 500)
        assertFalse(controlsShown())
        rule.onNode(clickLabelled(SHOW_CONTROLS)).performSemanticsAction(SemanticsActions.OnClick)
        rule.waitForIdle()
        assertTrue(controlsShown())
        assertFalse(cleanOn())
    }

    @OptIn(ExperimentalComposeUiApi::class)
    @Test
    fun `what clean mode hides takes no keyboard focus`() {
        val clean = mutableStateOf(true)
        var focused = false
        lateinit var focus: FocusManager
        rule.setContent {
            focus = LocalFocusManager.current
            LocalInputModeManager.current.requestInputMode(InputMode.Keyboard)
            Box(cleanFade(clean.value)) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Box(Modifier.size(48.dp).onFocusChanged { focused = it.isFocused }.clickable {})
                }
            }
        }
        rule.runOnIdle { focus.moveFocus(FocusDirection.Next) }
        rule.runOnIdle { assertFalse("focused while hidden", focused) }
        clean.value = false
        rule.runOnIdle { focus.moveFocus(FocusDirection.Next) }
        rule.runOnIdle { assertTrue("not focusable when shown", focused) }
    }
}
