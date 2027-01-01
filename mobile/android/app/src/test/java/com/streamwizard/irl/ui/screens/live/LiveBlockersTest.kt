package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.settings.IngestKeyText
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-371: the live view's blockers are buttons, and a dimmed Go live says why. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LiveBlockersTest {
    @get:Rule val rule = createComposeRule()

    private val actions = mutableListOf<PreLiveAction>()
    private var signIns = 0
    private var streamHeres = 0

    private fun show(state: LiveState) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = state,
                health = PhoneHealth(64, 38.0),
                canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                chat = { _, large -> Box(Modifier.size(200.dp, if (large) 120.dp else 60.dp).testTag(if (large) "chat-large" else "chat-small")) },
                onPreLiveAction = { actions += it },
                onSignIn = { signIns++ },
                onStreamHere = { streamHeres++ },
            ) {}
        }
    }

    private val preLive = LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)),
        cameraGranted = true, micGranted = true, keyStatus = KeyStatus.NONE, networks = setOf(LinkKind.WIFI),
    )

    @Test
    fun `the no key note opens the connections, a tap on the dimmed Go live says why`() {
        show(preLive)
        rule.onNodeWithText("Ingest key").performClick()
        assertEquals(listOf(PreLiveAction.OPEN_INGEST_KEY), actions)

        rule.onNodeWithContentDescription("Go live not possible: ${IngestKeyText.NO_KEY}").performClick()
        // The note and the hint by the rail; with a fix button the hint stays 5 s (SWIRL-378).
        rule.onAllNodesWithText(IngestKeyText.NO_KEY, useUnmergedTree = true).assertCountEquals(2)
        rule.mainClock.advanceTimeBy(5_500)
        rule.onAllNodesWithText(IngestKeyText.NO_KEY, useUnmergedTree = true).assertCountEquals(1)
    }

    @Test
    fun `without the mic permission the mic button runs the fix`() {
        show(preLive.copy(keyStatus = KeyStatus.READY, micGranted = false))
        rule.onNodeWithContentDescription("No mic: tap to fix").performClick()
        assertEquals(listOf(PreLiveAction.GRANT_MIC), actions)
    }

    @Test
    fun `while live without a mic in the stream the mic button only says when it works`() {
        val base = previewState(trouble = false)
        // Granted mid-stream: the running stream started without the mic.
        val pipeline = PipelineSnapshot(
            running = true, error = null, camera = null, encoder = null, targetBitrateBps = null, stats = null,
            captureToOutputUs = null, sensorLeadUs = null, timestampsMatched = 0, timestampsChecked = 0, ptsClock = null,
            malformedBuffers = 0, nonIncreasingTimestamps = 0, keyframesWithoutConfig = 0, recordingDir = null,
            recordingFrames = 0, recordingAudioFrames = 0, recordingAvStartOffsetUs = null, recordingError = null,
            encoders = emptyList(), audio = null, audioOffReason = "no microphone permission, recording video only",
            avHeadOffsetUs = null, audioConfigsRepeated = 0,
        )
        show(base.copy(micGranted = true, stream = base.stream.copy(pipeline = pipeline)))
        rule.onNodeWithContentDescription("No mic: tap to fix").performClick()
        assertEquals("no permission request while live", emptyList<PreLiveAction>(), actions)
        rule.onNodeWithText("Mic works from the next stream").assertExists()
        // The same hint again restarts its time.
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithContentDescription("No mic: tap to fix").performClick()
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithText("Mic works from the next stream").assertExists()
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText("Mic works from the next stream").assertDoesNotExist()
    }

    @Test
    fun `the chat button cycles small, large, hidden`() {
        show(preLive.copy(keyStatus = KeyStatus.READY))
        rule.onNodeWithTag("chat-small").assertExists()
        rule.onNodeWithContentDescription("Chat small, tap for large").performClick()
        rule.onNodeWithTag("chat-large").assertExists()
        rule.onNodeWithContentDescription("Chat large, tap to hide").performClick()
        rule.onNodeWithTag("chat-large").assertDoesNotExist()
        rule.onNodeWithTag("chat-small").assertDoesNotExist()
        rule.onNodeWithContentDescription("Chat hidden, tap to show").performClick()
        rule.onNodeWithTag("chat-small").assertExists()
    }

    @Test
    fun `login expired banner has a working Sign in button`() {
        val base = previewState(trouble = false)
        show(base.copy(stream = base.stream.copy(recovery = RecoveryState.LOGIN_EXPIRED)))
        rule.onNodeWithText("Sign in again to keep streaming").assertExists()
        rule.onNodeWithText("Sign in").performClick()
        assertEquals(1, signIns)
    }

    @Test
    fun `live on another phone has a working Stream here instead button`() {
        val base = previewState(trouble = false)
        show(base.copy(stream = base.stream.copy(recovery = RecoveryState.LIVE_ELSEWHERE)))
        rule.onNodeWithText("You're live on another phone").assertExists()
        rule.onNodeWithText("Stream here instead").performClick()
        assertEquals(1, streamHeres)
        assertEquals(0, signIns)
    }
}
