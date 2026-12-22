package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * SWIRL-366: on a small phone (640 x 360 dp) and the S24-like 915 x 412 dp, at font scale 1.0 and
 * 1.3, live with the banner, chat, links and the real mic meter: nothing covers anything else.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
// Real text measuring: the legacy mode lays every text out on one line.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LiveSmallScreenTest {
    @get:Rule val rule = createComposeRule()

    private fun show(fontScale: Float) {
        val base = previewState(trouble = true)
        val state = base.copy(stream = base.stream.copy(micMuted = true))
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = fontScale)) {
                StreamWizardTheme {
                    LiveLayout(
                        state = state,
                        health = PhoneHealth(64, 38.0),
                        zoom = "1.0x",
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                        overlay = { LiveAudioOverlay(state.stream, LiveAudioActions(level = { null }, setGainDb = {}, setNoiseReduction = {})) },
                        chat = { _, _ -> Box(Modifier.size(240.dp, 137.dp).testTag("chat")) },
                    ) {}
                }
            }
        }
    }

    private fun bounds(description: String) = rule.onNodeWithContentDescription(description, useUnmergedTree = true).getUnclippedBoundsInRoot()

    private fun linksPlate() = rule.onNode(SemanticsMatcher("links plate") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Link details" })
        .getUnclippedBoundsInRoot()

    private fun statusPlate() = rule.onNode(SemanticsMatcher("status plate") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Hide stream info" })
        .getUnclippedBoundsInRoot()

    private fun DpRect.overlaps(o: DpRect) = left < o.right && o.left < right && top < o.bottom && o.top < bottom

    private fun assertApart(what: String, a: DpRect, b: DpRect) = assertFalse("$what overlap: $a and $b", a.overlaps(b))

    private fun check(fontScale: Float, expectZoom: Boolean) {
        show(fontScale)
        val screen = rule.onRoot().getUnclippedBoundsInRoot()
        val meter = bounds("Microphone level: no audio")
        assertApart("mic meter and links plate", meter, linksPlate())
        // The rail is 4 dp wider than Stop on each side.
        val stop = bounds("Stop stream, hold to stop")
        assertTrue("mic meter ${meter.right} under the rail ${stop.left - 4.dp}", meter.right <= stop.left - 4.dp)
        assertTrue("mic meter off screen", meter.left >= 0.dp && meter.bottom <= screen.bottom)

        // The top row: status plate, viewers plate, zoom pill (when it fits) and the phone plate apart.
        val status = statusPlate()
        // The viewers plate drops itself where its count does not fit (SWIRL-296).
        val viewers = rule.onAllNodesWithContentDescription("Viewers").fetchSemanticsNodes().singleOrNull()?.let {
            rule.onNodeWithContentDescription("Viewers").getUnclippedBoundsInRoot()
        }
        val phone = rule.onNodeWithText("64 %").getUnclippedBoundsInRoot()
        assertApart("status and phone plates", status, phone)
        viewers?.let {
            assertApart("status and viewers plates", status, it)
            assertApart("viewers and phone plates", it, phone)
        }
        // A dropped pill leaves no node behind.
        val zoomShown = rule.onAllNodesWithText("1.0x").fetchSemanticsNodes().isNotEmpty()
        assertEquals("zoom pill shown", expectZoom, zoomShown)
        if (zoomShown) {
            val zoom = rule.onNodeWithText("1.0x")
            val zoomBounds = zoom.getUnclippedBoundsInRoot()
            val layouts = mutableListOf<TextLayoutResult>()
            zoom.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
            assertEquals("zoom pill wraps", 1, layouts.single().lineCount)
            layouts.single().let { assertTrue("zoom pill cut", it.size.width >= kotlin.math.ceil(it.multiParagraph.intrinsics.maxIntrinsicWidth)) }
            assertApart("zoom pill and status plate", zoomBounds, status)
            assertApart("zoom pill and phone plate", zoomBounds, phone)
            viewers?.let { assertApart("zoom pill and viewers plate", zoomBounds, it) }
        }

        // MIC MUTED under the status plate, clear of the banner.
        val muted = bounds("Microphone muted")
        assertTrue("MIC MUTED not under the status plate", muted.top >= status.bottom)
        val icon = bounds("Warning")
        val body = rule.onNodeWithText("Streaming on", substring = true).getUnclippedBoundsInRoot()
        assertApart("MIC MUTED and banner", muted, DpRect(icon.left - 14.dp, icon.top - 14.dp, body.right + 14.dp, body.bottom + 14.dp))

        // The stop hint sits above the mic meter's row.
        rule.onNodeWithContentDescription("Stop stream, hold to stop").performTouchInput { click(center) }
        rule.waitForIdle()
        assertApart("stop hint and mic meter", rule.onNodeWithText("Hold to stop").getUnclippedBoundsInRoot(), meter)
        rule.onNodeWithTag("chat").assertExists()
    }

    @Test
    @Config(qualifiers = "w640dp-h360dp-land")
    fun `small phone at font scale 1_0`() = check(1.0f, expectZoom = true)

    @Test
    @Config(qualifiers = "w640dp-h360dp-land")
    fun `small phone at font scale 1_3`() = check(1.3f, expectZoom = false)

    @Test
    @Config(qualifiers = "w915dp-h412dp-land")
    fun `large phone at font scale 1_0`() = check(1.0f, expectZoom = true)

    @Test
    @Config(qualifiers = "w915dp-h412dp-land")
    fun `large phone at font scale 1_3`() = check(1.3f, expectZoom = true)

    @Test
    @Config(qualifiers = "w640dp-h360dp-land")
    fun `with the banner the links status line keeps its room but is not shown`() {
        val rows = linkHealth(previewState(trouble = true).stream.links, emptySet())
        val line = linkStatusLine(rows)!!
        rule.setContent {
            StreamWizardTheme {
                Row {
                    LinksPlate(rows, Modifier.testTag("shown"))
                    LinksPlate(rows, Modifier.testTag("hidden"), statusVisible = false)
                }
            }
        }
        assertEquals(rule.onNodeWithTag("shown").getUnclippedBoundsInRoot().bottom, rule.onNodeWithTag("hidden").getUnclippedBoundsInRoot().bottom)
        rule.onAllNodesWithText(line).assertCountEquals(1)
    }

    // The meter's slot runs past the right edge there: its sheet must stay on screen, its scrim cover the rail.
    @Test
    @Config(qualifiers = "w640dp-h360dp-land")
    fun `small phone audio sheet stays on screen and a tap on the rail closes it`() {
        show(1.3f)
        rule.onNodeWithContentDescription("Microphone level: no audio").performClick()
        rule.waitForIdle()
        val sheet = rule.onNode(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Audio settings")).getUnclippedBoundsInRoot()
        assertTrue("audio sheet off screen: $sheet", sheet.left >= 0.dp && sheet.right <= 640.dp)
        // On the rail, above Stop: the scrim takes it.
        val stop = bounds("Stop stream, hold to stop")
        rule.onRoot().performTouchInput { click(Offset(((stop.left + stop.right) / 2).toPx(), (stop.top - 40.dp).toPx())) }
        rule.waitForIdle()
        rule.onNode(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Audio settings")).assertDoesNotExist()
    }
}
