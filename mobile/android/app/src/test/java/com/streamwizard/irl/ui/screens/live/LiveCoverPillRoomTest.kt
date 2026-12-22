package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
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
 * SWIRL-495: the cover pill with its longest text no longer squeezes the phone plate; temperature,
 * battery and OBS chip stay whole on one line, nothing else in the top row moves (the zoom pill
 * stays where it was shown), and the pill wraps between words.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
// Real text measuring: the legacy mode lays every text out on one line.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LiveCoverPillRoomTest {
    @get:Rule val rule = createComposeRule()

    private fun DpRect.overlaps(o: DpRect) = left < o.right && o.left < right && top < o.bottom && o.top < bottom

    private fun clickLabel(label: String) = SemanticsMatcher(label) { it.config.getOrNull(SemanticsActions.OnClick)?.label == label }

    private fun phonePlate() = rule.onNode(clickLabel("Cloud OBS scenes")).getUnclippedBoundsInRoot()

    /** The status plate, by either click label; null: none. */
    private fun statusPlate() = listOf("Hide stream info", "Show stream info").firstNotNullOfOrNull { label ->
        rule.onAllNodes(clickLabel(label)).fetchSemanticsNodes().singleOrNull()?.let { rule.onNode(clickLabel(label)).getUnclippedBoundsInRoot() }
    }

    private fun muted() = rule.onAllNodesWithContentDescription("Microphone muted").fetchSemanticsNodes().singleOrNull()?.let {
        rule.onNodeWithContentDescription("Microphone muted").getUnclippedBoundsInRoot()
    }

    private fun zoomShown() = rule.onAllNodesWithText("1.0x").fetchSemanticsNodes().isNotEmpty()

    /** One line, and the line as wide as the text: not wrapped, not cut. */
    private fun assertWhole(text: String) {
        val layouts = mutableListOf<TextLayoutResult>()
        rule.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
        val l = layouts.single()
        assertEquals("$text wraps", 1, l.lineCount)
        assertTrue("$text cut", l.size.width >= kotlin.math.ceil(l.multiParagraph.intrinsics.maxIntrinsicWidth))
    }

    /**
     * Turns [cover] on and checks the top row. [phoneFits]: the status and phone plates fit side by
     * side at all (on the narrow phone from font scale 1.5 they do not, pill or not). [zoomKept]: the
     * zoom pill stays where it was shown; on the narrow phone from 1.5 it gives way to the pill.
     * [phoneKept]: false where a readable pill does not fit beside the whole phone plate (narrow
     * phone at 2.0 with the longest privacy text: the pill keeps its longest word, "36 °C" takes 2 lines).
     */
    private fun check(
        fontScale: Float,
        phase: StreamPhase = StreamPhase.STREAMING,
        micMuted: Boolean = true,
        cover: StreamCover = StreamCover.Privacy,
        hideInfo: Boolean = false,
        phoneFits: Boolean = true,
        zoomKept: Boolean = true,
        phoneKept: Boolean = true,
    ) {
        var on by mutableStateOf(StreamCover.None)
        lateinit var measurer: TextMeasurer
        lateinit var density: Density
        val scenes = CloudObsScenes(
            { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
            { ObsCommandResult.Ok(it) },
            { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
            { _, _, _ -> ObsCommandResult.Ok(Unit) },
            CoroutineScope(Dispatchers.Unconfined),
        )
        scenes.setPrivacy(PrivacyObs.UNCONFIRMED)
        val base = previewState(trouble = false).copy(cloudObs = CloudObsView(CloudObsState.RUNNING))
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = fontScale)) {
                measurer = rememberTextMeasurer()
                density = LocalDensity.current
                StreamWizardTheme {
                    LiveLayout(
                        state = base.copy(stream = base.stream.copy(phase = phase, micMuted = micMuted, cover = on)),
                        health = PhoneHealth(64, 36.0),
                        zoom = "1.0x",
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                        onCover = {}, scenes = scenes,
                    ) { Box(Modifier) }
                }
            }
        }
        if (hideInfo) rule.onNode(clickLabel("Hide stream info")).performClick()
        rule.waitForIdle()
        val phoneBefore = phonePlate()
        val statusBefore = statusPlate()
        val mutedBefore = muted()
        val zoomBefore = zoomShown()

        on = cover
        rule.waitForIdle()
        if (phoneFits) listOf("36 °C", "64 %", "OBS on · Scenes").forEach(::assertWhole)
        if (phoneKept) assertEquals("phone plate moved", phoneBefore, phonePlate())
        assertEquals("status plate moved", statusBefore, statusPlate())
        assertEquals("MIC MUTED moved", mutedBefore, muted())
        if (zoomKept) assertEquals("zoom pill shown", zoomBefore, zoomShown())

        // The pill: under the plates above it, on screen, clear of the phone plate, wrapped between words.
        val text = if (cover == StreamCover.Privacy) PILL_PRIVACY else PILL_STARTING_SOON
        val pill = rule.onNodeWithContentDescription(text).getUnclippedBoundsInRoot()
        val screen = rule.onRoot().getUnclippedBoundsInRoot()
        (mutedBefore ?: statusBefore)?.let { assertTrue("pill not under the plates: $pill", pill.top >= it.bottom) }
        assertTrue("pill off screen: $pill", pill.left >= 0.dp && pill.top >= 0.dp && pill.right <= screen.right && pill.bottom <= screen.bottom)
        assertFalse("pill and phone plate overlap: $pill ${phonePlate()}", pill.overlaps(phonePlate()))
        // Its text's room: the pill less its 10 dp sides, the 16 dp icon and the 6 dp gap.
        val layout = with(density) { measurer.measure(text, liveText(13, 800), constraints = Constraints(maxWidth = (pill.right - pill.left - 42.dp).roundToPx())) }
        assertTrue("pill text breaks inside a word", layout.multiParagraph.intrinsics.minIntrinsicWidth <= layout.size.width)
    }

    @Test @Config(qualifiers = S24) fun `S24 streaming at font scale 1_0`() = check(1.0f)
    @Test @Config(qualifiers = S24) fun `S24 streaming at font scale 1_5`() = check(1.5f)
    @Test @Config(qualifiers = S24) fun `S24 streaming at font scale 2_0`() = check(2.0f)
    @Test @Config(qualifiers = NARROW) fun `narrow phone streaming at font scale 1_0`() = check(1.0f)
    @Test @Config(qualifiers = NARROW) fun `narrow phone streaming at font scale 1_5`() = check(1.5f, phoneFits = false)
    @Test @Config(qualifiers = NARROW) fun `narrow phone streaming at font scale 2_0`() = check(2.0f, phoneFits = false)

    @Test @Config(qualifiers = S24) fun `S24 streaming info hidden`() = check(1.0f, hideInfo = true)
    @Test @Config(qualifiers = NARROW) fun `narrow phone streaming info hidden at font scale 1_5`() = check(1.5f, hideInfo = true, phoneFits = false)

    @Test @Config(qualifiers = S24) fun `S24 starting at font scale 1_0`() = check(1.0f, StreamPhase.STARTING, micMuted = false)
    @Test @Config(qualifiers = S24) fun `S24 starting at font scale 1_5`() = check(1.5f, StreamPhase.STARTING, micMuted = false)
    @Test @Config(qualifiers = S24) fun `S24 starting at font scale 2_0`() = check(2.0f, StreamPhase.STARTING, micMuted = false)
    @Test @Config(qualifiers = NARROW) fun `narrow phone starting at font scale 1_0`() = check(1.0f, StreamPhase.STARTING, micMuted = false)
    @Test @Config(qualifiers = NARROW) fun `narrow phone starting at font scale 1_5`() = check(1.5f, StreamPhase.STARTING, micMuted = false, zoomKept = false)
    @Test @Config(qualifiers = NARROW) fun `narrow phone starting at font scale 2_0`() = check(2.0f, StreamPhase.STARTING, micMuted = false, phoneFits = false, zoomKept = false, phoneKept = false)

    @Test @Config(qualifiers = S24) fun `S24 starting soon while starting`() = check(1.0f, StreamPhase.STARTING, micMuted = false, cover = StreamCover.StartingSoon)
    @Test @Config(qualifiers = NARROW) fun `narrow phone starting soon while starting at font scale 2_0`() =
        check(2.0f, StreamPhase.STARTING, micMuted = false, cover = StreamCover.StartingSoon, zoomKept = false)

    @Test @Config(qualifiers = S24) fun `S24 stopping`() = check(1.0f, StreamPhase.STOPPING, micMuted = false)
    @Test @Config(qualifiers = NARROW) fun `narrow phone stopping at font scale 1_5`() = check(1.5f, StreamPhase.STOPPING, micMuted = false, zoomKept = false)

    @Test @Config(qualifiers = S24) fun `S24 starting with the mic muted`() = check(1.0f, StreamPhase.STARTING)
    @Test @Config(qualifiers = S24) fun `S24 starting with the mic muted at font scale 2_0`() = check(2.0f, StreamPhase.STARTING)
    @Test @Config(qualifiers = NARROW) fun `narrow phone starting with the mic muted`() = check(1.0f, StreamPhase.STARTING)

    private companion object {
        const val S24 = "w915dp-h412dp-land"
        const val NARROW = "w780dp-h360dp-land"
        const val PILL_PRIVACY = "Viewers see: Privacy screen · OBS not confirmed, retrying"
        const val PILL_STARTING_SOON = "Viewers see: Starting soon"
    }
}
