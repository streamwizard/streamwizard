package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.stream.RecoveryState
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-295: the status plate's info lines, their hide toggle, and room for what sits around it. */
@RunWith(RobolectricTestRunner::class)
// The S24 Ultra at its default display size (2340x1080 px at 450 dpi).
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LiveStatusPlateTest {
    @get:Rule val rule = createComposeRule()

    private val state = previewState(trouble = false)
    private val duration = liveDurationText(state.stream.streamingForUs!!)

    private fun show(fontScale: Float = 1f, touchLock: Boolean = false, state: LiveState = this.state) = rule.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
            StreamWizardTheme {
                LiveLayout(
                    state = state,
                    health = PhoneHealth(64, 38.0),
                    canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                    onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                    touchLock = touchLock,
                ) {}
            }
        }
    }

    @Test
    fun `a tap on the status plate hides the info lines, a second tap shows them`() {
        show()
        val bitrate = bitrateLine(state.stream)!!.text
        rule.onNodeWithText("fps", substring = true).assertExists()
        rule.onNodeWithText(duration).performClick()
        rule.onNodeWithText("fps", substring = true).assertDoesNotExist()
        rule.onNodeWithText(bitrate).assertDoesNotExist()
        // LIVE and the time stay.
        rule.onNodeWithText(duration).assertExists()
        rule.onNodeWithText(duration).performClick()
        rule.onNodeWithText("fps", substring = true).assertExists()
        rule.onNodeWithText(bitrate).assertExists()
    }

    @Test
    fun `touch lock keeps the info and takes the toggle away`() {
        show(touchLock = true)
        rule.onNodeWithText(duration).assertHasNoClickAction()
        rule.onNodeWithText("fps", substring = true).assertExists()
    }

    @Test
    fun `at font scale 1_3 the plate ends above the AE AF badge and clear of the control rail`() {
        show(fontScale = 1.3f)
        rule.onNodeWithText(duration).assertHasClickAction()
        val info = rule.onNodeWithText("fps", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val plateBottom = info.bottom + 10.dp
        assertTrue("plate over the AE/AF badge: $plateBottom > $LOCK_BADGE_TOP_ON_LIVE", plateBottom <= LOCK_BADGE_TOP_ON_LIVE)
        val rail = rule.onNodeWithContentDescription("Switch camera").getUnclippedBoundsInRoot()
        assertTrue("plate under the control rail", info.right + 14.dp < rail.left)
    }

    @Test
    fun `RECONNECTING at font scale 1_3 keeps the plate above the warning banner and clear of the phone plate`() {
        val state = state.copy(stream = state.stream.copy(recovery = RecoveryState.NEW_SESSION, recoveryMessage = "Getting a new session"))
        show(fontScale = 1.3f, state = state)
        val time = rule.onNodeWithText(duration, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val info = rule.onNodeWithText("fps", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        rule.onNodeWithText("RECONNECTING", useUnmergedTree = true).assertExists()
        // Wider than with LIVE, so it may reach past the banner's left edge: the banner sits under
        // the top row, and the AE/AF badge check (LiveTroubleBannerTest) depends on the banner only.
        val warning = rule.onNodeWithContentDescription("Error", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("banner over the plate", warning.top - 14.dp >= info.bottom + 10.dp)
        // The arrow (20 dp after a 10 dp gap) ends the first row. The phone plate starts 46 dp before
        // the battery text: 14 dp plate padding, then the chip's 8 dp padding, 18 dp icon, 6 dp gap.
        val plateRight = maxOf(time.right + 30.dp, info.right) + 14.dp
        val battery = rule.onNodeWithText("64 %", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("plate into the phone plate: $plateRight > ${battery.left - 46.dp}", plateRight < battery.left - 46.dp)
    }
}
