package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performTouchInput
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Stop must be held for [HOLD_TO_STOP_MS], also with "Remove animations" on in the phone's settings. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
class LiveHoldToStopTest {
    /** The phone's animator duration scale at 0. */
    private object NoAnimations : MotionDurationScale {
        override val scaleFactor = 0f
    }

    @get:Rule val rule = createComposeRule(NoAnimations)

    private var stops = 0
    private var taps = 0

    private fun showRail() = rule.setContent {
        StreamWizardTheme {
            ControlRail(
                onSettings = {},
                micMuted = false,
                micGranted = true,
                onToggleMute = {},
                canFlip = false,
                onFlip = {},
                torchSupported = false,
                torchOn = false,
                onToggleTorch = {},
                live = true,
                canGoLive = true,
                onGoLive = {},
                onStop = { stops++ },
                onStopTapped = { taps++ },
            )
        }
    }

    private fun stopButton() = rule.onNodeWithContentDescription("Stop stream, hold to stop")

    @Test
    fun `with animations off a tap or a short press does not stop the stream`() {
        showRail()
        rule.mainClock.autoAdvance = false
        stopButton().performTouchInput { click(center) }
        rule.mainClock.advanceTimeBy(HOLD_TO_STOP_MS.toLong())
        assertEquals(0, stops)
        assertEquals(1, taps)

        stopButton().performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(HOLD_TO_STOP_MS / 2L)
        stopButton().performTouchInput { up() }
        rule.mainClock.advanceTimeBy(HOLD_TO_STOP_MS.toLong())
        assertEquals(0, stops)
        assertEquals(2, taps)
    }

    @Test
    fun `with animations off a full hold stops the stream once`() {
        showRail()
        rule.mainClock.autoAdvance = false
        stopButton().performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(HOLD_TO_STOP_MS - 100L)
        assertEquals("not before the full hold", 0, stops)
        rule.mainClock.advanceTimeBy(200)
        assertEquals(1, stops)
        stopButton().performTouchInput { up() }
        rule.mainClock.advanceTimeBy(100)
        assertEquals(1, stops)
        assertEquals("a hold is no tap", 0, taps)
    }
}
