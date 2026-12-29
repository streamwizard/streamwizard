package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-378: greyed rail buttons say why; Go live names the missing thing with its fix, a soft one warns first. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LiveSayWhyTest {
    @get:Rule val rule = createComposeRule()

    private val actions = mutableListOf<PreLiveAction>()
    private var goLives = 0

    private val ready = LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)),
        cameraGranted = true, micGranted = true, keyStatus = KeyStatus.READY, networks = setOf(LinkKind.WIFI),
    )

    private fun show(state: LiveState, pip: PipButton? = null) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = state,
                health = PhoneHealth(64, 38.0),
                canFlip = true, onFlip = {}, torchSupported = false, torchOn = false, onToggleTorch = {},
                onGoLive = { goLives++ }, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                pip = pip,
                onPreLiveAction = { actions += it },
            ) {}
        }
    }

    private fun tapGoLive() = rule.onNodeWithText("GO\nLIVE").performClick()

    @Test
    fun `a tap on the greyed PiP button says why in the rail hint`() {
        show(ready, PipButton(on = false, swaps = false, reason = "Not at 60 fps", onClick = {}))
        rule.onNodeWithText("Not at 60 fps").assertDoesNotExist()
        // One TalkBack node that names the button and says why.
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.onNodeWithContentDescription("Picture-in-picture, Not at 60 fps").performClick()
        rule.onNodeWithText("Not at 60 fps").assertExists()
    }

    @Test
    fun `a tap on the dimmed Go live shows the reason and its fix button`() {
        show(ready.copy(cameraGranted = false))
        // The pre-live note has it already; the tap adds the hint by the rail.
        rule.onAllNodesWithText("Grant camera").assertCountEquals(1)
        rule.onNodeWithContentDescription("Go live not possible: Camera access is off").performClick()
        rule.onAllNodesWithText("Camera access is off", useUnmergedTree = true).assertCountEquals(2)
        rule.onAllNodesWithText("Grant camera").assertCountEquals(2)
        rule.onAllNodesWithText("Grant camera")[1].performClick()
        assertEquals(listOf(PreLiveAction.GRANT_CAMERA), actions)
        assertEquals(0, goLives)
    }

    @Test
    fun `offline the first tap warns without repeating the note on screen, the second goes live`() {
        show(ready.copy(networks = emptySet()))
        rule.onNodeWithContentDescription("Go live. No internet. Turn on Wi-Fi or mobile data.").assertExists()
        tapGoLive()
        assertEquals("warned, not live", 0, goLives)
        // The pre-live note already says it with its button: the rail only says how to go anyway.
        rule.onNodeWithText(GO_ANYWAY, useUnmergedTree = true).assertExists()
        rule.onAllNodesWithText("No internet. Turn on Wi-Fi or mobile data.", substring = true, useUnmergedTree = true).assertCountEquals(1)
        rule.onAllNodesWithText("Internet settings").assertCountEquals(1)
        rule.onNodeWithText("Internet settings").performClick()
        assertEquals(listOf(PreLiveAction.OPEN_INTERNET_SETTINGS), actions)
        tapGoLive()
        assertEquals(1, goLives)
        rule.onNodeWithText(GO_ANYWAY, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun `no mic warns with its fix button in the rail hint`() {
        show(ready.copy(micGranted = false))
        tapGoLive()
        rule.onNodeWithText("No mic: the stream will be silent\n$GO_ANYWAY", useUnmergedTree = true).assertExists()
        // The pre-live note's and the hint's.
        rule.onAllNodesWithText("Grant mic").assertCountEquals(2)
        rule.onAllNodesWithText("Grant mic")[1].performClick()
        assertEquals(listOf(PreLiveAction.GRANT_MIC), actions)
        assertEquals(0, goLives)
    }

    @Test
    fun `internet and mic both missing warn one after the other, the third tap goes`() {
        show(ready.copy(networks = emptySet(), micGranted = false))
        tapGoLive()
        rule.onNodeWithText(GO_ANYWAY, useUnmergedTree = true).assertExists()
        tapGoLive()
        assertEquals("the mic warns, not live silent", 0, goLives)
        rule.onNodeWithText("No mic: the stream will be silent", substring = true, useUnmergedTree = true).assertExists()
        tapGoLive()
        assertEquals(1, goLives)
    }

    @Test
    fun `once the warning is gone a tap warns again`() {
        show(ready.copy(micGranted = false))
        tapGoLive()
        rule.onNodeWithText("No mic: the stream will be silent", substring = true, useUnmergedTree = true).assertExists()
        rule.mainClock.advanceTimeBy(HINT_WITH_FIX_MS + 500)
        tapGoLive()
        assertEquals(0, goLives)
        tapGoLive()
        assertEquals(1, goLives)
    }
}
