package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.CompositionLocalProvider
import com.streamwizard.irl.stream.PowerWarning
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-317: the VPN warning on the S24 (landscape, font scale 1.3) is whole and covers no plate; SWIRL-377: as high as the plates allow. */
@RunWith(RobolectricTestRunner::class)
// The S24 Ultra at its default display size (2340x1080 px at 450 dpi).
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
// Real text measuring: the legacy mode lays every text out on one line.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LiveTroubleBannerTest {
    @get:Rule val rule = createComposeRule()

    @Test
    fun `the VPN warning shows its whole text below the top plates at font scale 1_3`() {
        val base = previewState(trouble = false)
        val state = base.copy(stream = base.stream.copy(vpnBlocksBonding = true))
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) {
                StreamWizardTheme {
                    LiveLayout(
                        state = state,
                        health = PhoneHealth(64, 38.0),
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                    ) {}
                }
            }
        }
        // Unmerged: the notice merges its texts for TalkBack (SWIRL-377).
        val body = rule.onNodeWithText(VPN_BANNER.body, useUnmergedTree = true).assertIsDisplayed()
        val layouts = mutableListOf<TextLayoutResult>()
        body.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
        layouts.single().let { assertFalse("body text cut: ${it.lineCount} lines in ${it.size}", it.hasVisualOverflow) }

        // The banner's top is its warning icon less the 8dp padding.
        val bannerTop = rule.onNodeWithContentDescription("Warning", useUnmergedTree = true).getUnclippedBoundsInRoot().top - 8.dp
        // The status plate ends at its info line (under the bitrate line) plus its padding.
        val bitrate = rule.onNodeWithText(bitrateLine(state.stream)!!.text, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val info = rule.onNodeWithText("fps", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val liveBottom = info.bottom + 10.dp
        val plateRight = maxOf(bitrate.right, info.right) + 14.dp
        // The AE/AF LOCK badge sits under the status plate and is narrower than it: a banner that
        // starts right of the plate leaves the badge free (seen covered on the S24).
        val bannerLeft = rule.onNodeWithContentDescription("Warning", useUnmergedTree = true).getUnclippedBoundsInRoot().left - 12.dp
        assertTrue("banner over the AE/AF badge: $bannerLeft < $plateRight", bannerLeft >= plateRight)
        // The phone plate ends at its chips (6 dp padding) plus its own 10 dp.
        val phoneBottom = rule.onNodeWithText("64 %").getUnclippedBoundsInRoot().bottom + 16.dp
        assertTrue("banner over the phone plate: $bannerTop < $phoneBottom", bannerTop >= phoneBottom)
        assertTrue("banner off screen", body.getUnclippedBoundsInRoot().bottom <= rule.onRoot().getUnclippedBoundsInRoot().bottom)
    }

    @Test
    fun `a narrow notice right of the status plate starts under the phone plate, higher`() {
        val base = previewState(trouble = false)
        val state = base.copy(stream = base.stream.copy(powerWarning = PowerWarning("Battery low", "12 % left. Plug in a charger.")))
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) {
                StreamWizardTheme {
                    LiveLayout(
                        state = state,
                        health = PhoneHealth(12, 38.0),
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                    ) {}
                }
            }
        }
        val icon = rule.onNodeWithContentDescription("Warning", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val notice = DpRect(icon.left - 12.dp, icon.top - 8.dp, icon.right, icon.bottom)
        // The status plate's own bounds: its tap target (show/hide stream info).
        val plate = rule.onNode(SemanticsMatcher("status plate") { it.config.getOrNull(SemanticsActions.OnClick)?.label?.endsWith("stream info") == true })
            .getUnclippedBoundsInRoot()
        val phoneBottom = rule.onNodeWithText("12 %").getUnclippedBoundsInRoot().bottom + 16.dp
        assertTrue("notice $notice not right of the plate $plate", notice.left >= plate.right)
        assertTrue("notice $notice not raised beside the plate $plate", notice.top < plate.bottom)
        assertTrue("notice $notice over the phone plate ($phoneBottom)", notice.top >= phoneBottom)
    }

    @Test
    // Narrower: the centred VPN warning starts left of the status plate's edge.
    @Config(qualifiers = "w700dp-h384dp-land")
    fun `a notice that reaches under the status plate still starts below it`() {
        val base = previewState(trouble = false)
        val state = base.copy(stream = base.stream.copy(vpnBlocksBonding = true))
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) {
                StreamWizardTheme {
                    LiveLayout(
                        state = state,
                        health = PhoneHealth(64, 38.0),
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                    ) {}
                }
            }
        }
        val icon = rule.onNodeWithContentDescription("Warning", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val plate = rule.onNode(SemanticsMatcher("status plate") { it.config.getOrNull(SemanticsActions.OnClick)?.label?.endsWith("stream info") == true })
            .getUnclippedBoundsInRoot()
        assertTrue("notice ${icon.left - 12.dp} not under the plate ${plate.right}: test setup", icon.left - 12.dp < plate.right)
        assertTrue("notice ${icon.top - 8.dp} over the status plate ${plate.bottom}", icon.top - 8.dp >= plate.bottom)
    }
}
