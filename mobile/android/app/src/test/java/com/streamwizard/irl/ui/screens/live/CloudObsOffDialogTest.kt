package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-416/417: Go live with Cloud OBS off asks; "Start OBS" only starts OBS, "Go live anyway" only goes live. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CloudObsOffDialogTest {
    @get:Rule val rule = createComposeRule()

    private var goLives = 0
    private var obsStarts = 0

    private val obsOff = LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)),
        cameraGranted = true, micGranted = true, keyStatus = KeyStatus.READY, networks = setOf(LinkKind.WIFI),
        cloudObs = CloudObsView(state = CloudObsState.OFF),
    )

    private fun showAndAsk() {
        rule.setContent {
            StreamWizardTheme {
                LiveLayout(
                    state = obsOff,
                    health = PhoneHealth(64, 38.0),
                    canFlip = true, onFlip = {}, torchSupported = false, torchOn = false, onToggleTorch = {},
                    onGoLive = { goLives++ }, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                    onStartCloudObs = { obsStarts++ },
                ) {}
            }
        }
        rule.onNodeWithText("GO\nLIVE").performClick()
        rule.onNodeWithText("Cloud OBS is off").assertExists()
    }

    @Test
    fun `Start OBS starts Cloud OBS and does not go live`() {
        showAndAsk()
        rule.onNodeWithText("Start OBS").performClick()
        assertEquals(1, obsStarts)
        assertEquals(0, goLives)
        rule.onNodeWithText("Cloud OBS is off").assertDoesNotExist()
    }

    @Test
    fun `Go live anyway goes live without starting OBS`() {
        showAndAsk()
        rule.onNodeWithText("Go live anyway").performClick()
        assertEquals(0, obsStarts)
        assertEquals(1, goLives)
    }
}
