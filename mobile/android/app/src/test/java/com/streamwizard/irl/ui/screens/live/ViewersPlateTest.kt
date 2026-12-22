package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.FAKE_CHANNEL
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlin.math.ceil
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-296: viewers and title between the top plates, the title cut cleanly, nothing while not live. */
@RunWith(RobolectricTestRunner::class)
// The S24 Ultra at its default display size (2340x1080 px at 450 dpi).
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ViewersPlateTest {
    @get:Rule val rule = createComposeRule()

    private val live = previewState(trouble = false)
    private val count = thousandsText(FAKE_CHANNEL.viewers)

    private fun show(state: LiveState, fontScale: Float) = rule.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
            StreamWizardTheme {
                LiveLayout(
                    state = state,
                    health = PhoneHealth(64, 38.0),
                    zoom = ZOOM,
                    canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                    onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                ) {}
            }
        }
    }

    private fun checkFits() {
        val title = rule.onNodeWithText(FAKE_CHANNEL.title, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        title.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
        assertEquals("title on one line", 1, layouts.single().lineCount)
        assertTrue("long title not cut", layouts.single().isLineEllipsized(0))
        rule.onNodeWithText(count, useUnmergedTree = true).assertExists()

        val plate = rule.onNodeWithContentDescription("Viewers").getUnclippedBoundsInRoot()
        val time = rule.onNodeWithText(liveDurationText(live.stream.streamingForUs!!), useUnmergedTree = true).getUnclippedBoundsInRoot()
        val info = rule.onNodeWithText("fps", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        // Status plate: the arrow (10 + 20 dp) ends its first row, 14 dp padding.
        val statusRight = maxOf(time.right + 30.dp, info.right) + 14.dp
        // Phone plate: 46 dp from its edge to the battery text.
        val phoneLeft = rule.onNodeWithText("64 %", useUnmergedTree = true).getUnclippedBoundsInRoot().left - 46.dp
        assertTrue("over the status plate: ${plate.left} < $statusRight", plate.left >= statusRight)
        assertTrue("over the phone plate: ${plate.right} > $phoneLeft", plate.right <= phoneLeft)
        // SWIRL-346: the zoom pill (10 dp padding around its text) sits beside the plate, not on it.
        val zoom = rule.onNodeWithText(ZOOM, useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("under the zoom pill: ${plate.right} > ${zoom.left - 10.dp}", plate.right <= zoom.left - 10.dp)
        assertTrue("zoom pill over the phone plate: ${zoom.right + 10.dp} > $phoneLeft", zoom.right + 10.dp <= phoneLeft)
    }

    @Test
    fun `while live the count shows whole and a long title is cut between the corner plates`() {
        show(live, fontScale = 1f)
        checkFits()
    }

    @Test
    fun `at font scale 1_3 it still fits between the corner plates`() {
        show(live, fontScale = 1.3f)
        checkFits()
    }

    @Test
    @Config(qualifiers = S21)
    fun `on the S21 the plate fits beside the zoom pill`() {
        show(live, fontScale = 1f)
        checkFits()
    }

    @Test
    @Config(qualifiers = S21)
    fun `on the S21 at font scale 1_3 the plate fits beside the zoom pill`() {
        show(live, fontScale = 1.3f)
        checkFits()
    }

    @Test
    fun `at font scale 1_3 the count is whole or there is no plate, whatever the room`() {
        var room by mutableStateOf(40.dp)
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.3f)) {
                // The outer Box frees the inner one from the root's full-width constraint.
                StreamWizardTheme { Box { Box(Modifier.width(room)) { ViewersPlate(FAKE_CHANNEL) } } }
            }
        }
        var shown = 0
        var hidden = 0
        for (w in 40..240 step 4) {
            room = w.dp
            rule.waitForIdle()
            if (rule.onAllNodesWithContentDescription("Viewers").fetchSemanticsNodes().isEmpty()) {
                hidden++
                continue
            }
            shown++
            val layouts = mutableListOf<TextLayoutResult>()
            rule.onNodeWithText(count, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
            val l = layouts.single()
            // Not hasVisualOverflow: it is also true when the text fits a box narrower than its paragraph width.
            val need = ceil(l.multiParagraph.intrinsics.maxIntrinsicWidth).toInt()
            assertTrue("count cut in $w dp: needs $need, has ${l.size.width}", l.lineCount == 1 && l.size.width >= need)
        }
        assertTrue("never hidden: $hidden", hidden > 0)
        assertTrue("never shown: $shown", shown > 0)
    }

    @Test
    fun `nothing before live`() {
        show(LiveState(stream = StreamState(previewSize = VideoSize(1920, 1080)), cameraGranted = true, keyStatus = KeyStatus.READY), fontScale = 1f)
        rule.onNodeWithContentDescription("Viewers").assertDoesNotExist()
        rule.onNodeWithText(FAKE_CHANNEL.title).assertDoesNotExist()
    }

    private companion object {
        const val ZOOM = "1.0x"

        /** The S21+ at its default display size (2400x1080 px at 450 dpi). */
        const val S21 = "w853dp-h384dp-land"
    }
}
