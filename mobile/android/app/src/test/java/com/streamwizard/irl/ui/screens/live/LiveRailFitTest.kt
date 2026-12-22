package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * SWIRL-347: the PiP button made the rail one button taller than a phone's landscape height.
 * Go live / Stop is the one control that must never shrink or leave the screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LiveRailFitTest {
    @get:Rule val rule = createComposeRule()

    /** The rail with every button it can have, as the live screen places it. */
    private fun showFullRail(live: Boolean = false, full: Boolean = true) = rule.setContent {
        StreamWizardTheme {
            Box(Modifier.fillMaxSize()) {
                ControlRail(
                    onSettings = {},
                    micMuted = false,
                    micGranted = true,
                    onToggleMute = {},
                    canFlip = true,
                    onFlip = {},
                    torchSupported = true,
                    torchOn = false,
                    onToggleTorch = {},
                    live = live,
                    canGoLive = true,
                    onGoLive = {},
                    onStop = {},
                    onStopTapped = {},
                    modifier = Modifier.padding(LIVE_EDGE).align(Alignment.CenterEnd),
                    onSnapshot = {}.takeIf { full },
                    pip = PipButton(on = false, swaps = false, reason = null, onClick = {}).takeIf { full },
                )
            }
        }
    }

    private fun goLive() = rule.onNodeWithText("GO\nLIVE").getUnclippedBoundsInRoot()

    // The S24 at its default display size: with settings on the rail too (SWIRL-366) all six buttons
    // no longer fit; the last one scrolls into view at full size, a hint says there is more.
    @Test
    @Config(qualifiers = "w832dp-h384dp-land")
    fun `on the S24 the last button scrolls into view under a hint and Go live keeps its size`() {
        showFullRail()
        assertEquals(56.dp, goLive().height)
        rule.onNodeWithTag(RAIL_MORE_TAG).assertExists()
        val snapshot = rule.onNodeWithContentDescription("Save a snapshot to the gallery").performScrollTo().getUnclippedBoundsInRoot()
        assertEquals(56.dp, snapshot.height)
        assertTrue("snapshot ${snapshot.bottom} runs under Go live ${goLive().top}", snapshot.bottom <= goLive().top)
        rule.onNodeWithTag(RAIL_MORE_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w832dp-h384dp-land")
    fun `no more hint when every button fits`() {
        showFullRail(full = false)
        rule.onNodeWithTag(RAIL_MORE_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w780dp-h360dp-land")
    fun `on a 360 dp high phone Go live and Stop keep their size`() {
        showFullRail()
        assertEquals(56.dp, goLive().height)
        assertTrue("Go live ends at ${goLive().bottom}", goLive().bottom <= 360.dp - LIVE_EDGE)
    }

    @Test
    @Config(qualifiers = "w780dp-h360dp-land")
    fun `on a 360 dp high phone Stop keeps its size while live`() {
        showFullRail(live = true)
        assertEquals(56.dp, rule.onNodeWithContentDescription("Stop stream, hold to stop").getUnclippedBoundsInRoot().height)
    }
}
