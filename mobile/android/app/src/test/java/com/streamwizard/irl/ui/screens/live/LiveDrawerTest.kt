package com.streamwizard.irl.ui.screens.live

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.workflows.PressResult
import com.streamwizard.irl.workflows.WorkflowButton
import com.streamwizard.irl.workflows.WorkflowButtons
import com.streamwizard.irl.workflows.WorkflowButtonsBackend
import com.streamwizard.irl.workflows.WorkflowButtonsResult
import kotlinx.coroutines.MainScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The drawer beside the rail: how it opens and closes, and what its buttons do. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land-xhdpi")
class LiveDrawerTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private var torch = 0
    private var mutes = 0
    private var settings = 0
    private var stops = 0
    private var previewTaps = 0
    private val covers = mutableListOf<StreamCover>()

    private fun show(phase: StreamPhase = StreamPhase.STREAMING, workflows: WorkflowButtons? = null) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = LiveState(
                    stream = StreamState(phase = phase, previewSize = VideoSize(1920, 1080), streamingSinceUs = 1),
                    cameraGranted = true, micGranted = true,
                ),
                health = PhoneHealth(64, 38.0),
                canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = { torch++ },
                onGoLive = {}, onStop = { stops++ }, onToggleMute = { mutes++ }, onOpenSettings = { settings++ },
                onSnapshot = {}, onCover = { covers += it }, onEditLayout = {}.takeIf { phase == StreamPhase.IDLE },
                pip = PipButton(on = false, swaps = false, reason = null, onClick = {}),
                overlay = { Text("mic meter") },
                chat = { _, _ -> Text("chat") },
                workflows = workflows,
            ) { Box(Modifier.fillMaxSize().background(Color(0xFF6F8A9A)).clickable { previewTaps++ }) }
        }
    }

    private fun button(name: String) = rule.onNodeWithContentDescription(name)
    private fun open() = button("More buttons").performClick()
    private fun assertOpen() = rule.onNodeWithText(DRAWER_TITLE).assertExists()
    private fun assertShut() = rule.onNodeWithText(DRAWER_TITLE).assertDoesNotExist()

    private class Backend(var list: WorkflowButtonsResult, val answer: PressResult = PressResult.SENT) : WorkflowButtonsBackend {
        val pressed = mutableListOf<String>()
        override suspend fun list() = list
        override suspend fun press(id: String, pressId: String) = answer.also { pressed += id }
    }

    private val hype = WorkflowButtonsResult.Ok(listOf(WorkflowButton("w1", "Hype", "flame", "red"), WorkflowButton("w2", "New look", "not-known-yet", "x")))

    @Test
    fun `workflow buttons stand above the phone's own, and a tap starts one`() {
        val backend = Backend(hype)
        show(workflows = WorkflowButtons(backend, MainScope()))
        open()
        button("Start New look").assertExists()
        button("Start Hype").performClick()
        rule.waitForIdle()
        assertEquals(listOf("w1"), backend.pressed)
        assertOpen()
        val top = { name: String -> button(name).fetchSemanticsNode().boundsInRoot.top }
        assertTrue(top("Start Hype") < top("Turn flashlight on"))
    }

    @Test
    fun `a press that fails says why`() {
        show(workflows = WorkflowButtons(Backend(hype, PressResult.FAILED), MainScope()))
        open()
        button("Start Hype").performClick()
        rule.onNodeWithText("\"Hype\" did not start. Try again").assertExists()
    }

    @Test
    fun `no buttons yet tells how to make one, a failed read can be tried again`() {
        val backend = Backend(WorkflowButtonsResult.Failure)
        show(workflows = WorkflowButtons(backend, MainScope()))
        open()
        rule.onNodeWithText("Could not load your buttons.").assertExists()
        backend.list = WorkflowButtonsResult.Ok(emptyList())
        rule.onNodeWithText("Try again").performClick()
        rule.onNodeWithText("No buttons yet.", substring = true).assertExists()
    }

    @Test
    fun `the arrow opens and closes it`() {
        show()
        assertShut()
        open()
        assertOpen()
        button("Close more buttons").performClick()
        assertShut()
    }

    @Test
    fun `a swipe left that starts on a rail button opens it and does not press the button`() {
        show()
        button("Mute microphone").performTouchInput { swipe(center, center.copy(x = center.x - 250.dp.toPx())) }
        assertOpen()
        assertEquals(0, mutes)
        button("Turn flashlight on").performTouchInput { swipe(center, center.copy(x = center.x + 250.dp.toPx())) }
        assertShut()
        assertEquals(0, torch)
    }

    @Test
    fun `a short slow drag lets it fall shut again`() {
        show()
        button("Mute microphone").performTouchInput { swipe(center, center.copy(x = center.x - 60.dp.toPx()), durationMillis = 2_000) }
        assertShut()
    }

    @Test
    fun `a tap beside it and back close it, and the tap does not reach the camera`() {
        show()
        open()
        rule.onRoot().performTouchInput { click(Offset(150.dp.toPx(), height / 2f)) }
        assertShut()
        assertEquals(0, previewTaps)
        open()
        rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
        assertShut()
    }

    @Test
    fun `a toggle keeps it open, Settings closes it`() {
        show()
        open()
        button("Turn flashlight on").performClick()
        button("Show Starting soon to viewers").performClick()
        assertOpen()
        assertEquals(1, torch)
        assertEquals(listOf(StreamCover.StartingSoon), covers)
        button("Settings").performClick()
        assertEquals(1, settings)
        assertShut()
    }

    @Test
    fun `mic, Privacy and Stop still work while it is open`() {
        show()
        open()
        button("Mute microphone").performClick()
        button("Show Privacy screen to viewers").performClick()
        rule.mainClock.autoAdvance = false
        button("Stop stream, hold to stop").performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(HOLD_TO_STOP_MS + 200L)
        assertEquals(1, mutes)
        assertEquals(listOf(StreamCover.Privacy), covers)
        assertEquals(1, stops)
    }
}
