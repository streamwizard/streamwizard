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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpRect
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
 * SWIRL-347, SWIRL-366: on a phone's landscape height every rail button is in sight without
 * scrolling, and Go live / Stop never shrinks or leaves the screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LiveRailFitTest {
    @get:Rule val rule = createComposeRule()

    /** The rail with every button it can have, as the live screen places it. */
    private fun showFullRail(live: Boolean = false) = rule.setContent {
        StreamWizardTheme {
            Box(Modifier.fillMaxSize()) {
                ControlRail(
                    micMuted = false,
                    micGranted = true,
                    onToggleMute = {},
                    canFlip = true,
                    onFlip = {},
                    live = live,
                    canGoLive = true,
                    onGoLive = {},
                    onStop = {},
                    onStopTapped = {},
                    drawer = rememberLiveDrawer(),
                    modifier = Modifier.padding(LIVE_EDGE).align(Alignment.CenterEnd),
                    chat = ChatSize.SMALL,
                    onCover = {},
                )
            }
        }
    }

    private fun assertAllInSight(last: DpRect, screenHeight: Dp) {
        rule.onNodeWithTag(RAIL_MORE_TAG).assertDoesNotExist()
        assertEquals(56.dp, last.height)
        assertTrue("${last.bottom} is off the screen", last.bottom <= screenHeight - LIVE_EDGE)
        val buttons = listOf("Mute microphone", "Switch camera", "Show Privacy screen to viewers", "Chat small, tap for large", "More buttons")
            .map { rule.onNodeWithContentDescription(it).getUnclippedBoundsInRoot() }
        buttons.forEach { assertTrue("only ${it.height} high", it.height >= 48.dp) }
        (buttons + last).zipWithNext { above, below -> assertTrue("$above runs into $below", above.bottom <= below.top + 0.5.dp) }
    }

    @Test
    @Config(qualifiers = "w832dp-h384dp-land")
    fun `on the S24 every button is in sight`() {
        showFullRail()
        assertAllInSight(rule.onNodeWithText("GO\nLIVE").getUnclippedBoundsInRoot(), 384.dp)
    }

    @Test
    @Config(qualifiers = "w780dp-h360dp-land")
    fun `on a 360 dp high phone every button is in sight while live`() {
        showFullRail(live = true)
        assertAllInSight(rule.onNodeWithContentDescription("Stop stream, hold to stop").getUnclippedBoundsInRoot(), 360.dp)
    }

    @Test
    @Config(qualifiers = "w640dp-h300dp-land")
    fun `on a very low screen the buttons scroll, the arrow and Go live stay`() {
        showFullRail()
        rule.onNodeWithTag(RAIL_MORE_TAG).assertExists()
        val arrow = rule.onNodeWithContentDescription("More buttons").getUnclippedBoundsInRoot()
        val goLive = rule.onNodeWithText("GO\nLIVE").getUnclippedBoundsInRoot()
        assertEquals(56.dp, goLive.height)
        assertTrue(arrow.bottom <= goLive.top)
    }
}
