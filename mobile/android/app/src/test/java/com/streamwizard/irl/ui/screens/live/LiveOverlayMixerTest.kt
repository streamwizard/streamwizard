package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlaySoundMode
import com.streamwizard.irl.overlay.OverlaySoundMode.BOTH
import com.streamwizard.irl.overlay.OverlaySoundMode.MIC_ONLY
import com.streamwizard.irl.overlay.OverlaySoundMode.STREAM_ONLY
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
class LiveOverlayMixerTest {
    @get:Rule val rule = createComposeRule()

    @Test
    fun slidersFollowTheMode() {
        assertEquals(MixerSliders(phoneShown = true, streamShown = false), mixerSliders(MIC_ONLY))
        assertEquals(MixerSliders(phoneShown = false, streamShown = true), mixerSliders(STREAM_ONLY))
        assertEquals(MixerSliders(phoneShown = true, streamShown = true), mixerSliders(BOTH))
    }

    @Test
    fun volumeSnapsToWholeFivePercent() {
        assertEquals(0.95f, snapVolume(0.97f), 0f)
        assertEquals(1f, snapVolume(0.98f), 0f)
        assertEquals(0f, snapVolume(0.02f), 0f)
        assertEquals(0.35f, snapVolume(0.33f), 0f)
        assertEquals(0.35f, snapVolume(0.35000002f), 0f)
        assertEquals(0f, snapVolume(0f), 0f)
        assertEquals(1f, snapVolume(1f), 0f)
    }

    @Test
    fun soundModeLabels() {
        assertEquals(listOf("Only me", "Only viewers", "Both"), OverlaySoundMode.entries.map(::soundModeLabel))
    }

    private var overlays by mutableStateOf(listOf<Overlay>())

    private fun show(earbuds: Boolean, mode: OverlaySoundMode = BOTH, volume: Float = 0.5f) {
        overlays = listOf(Overlay("1", OverlayKind.CUSTOM, "Chat", "https://chat.example.com/w", 1280, 720, showOnPhone = true, volume = volume, soundMode = mode))
        // Narrow, so 20 dp is more than one 5 % step: a tap-to-jump would show.
        // The outer Box drops the root min width, which would stretch the inner one.
        rule.setContent { StreamWizardTheme { Box { Box(Modifier.width(240.dp)) { LiveOverlayMixer(overlays, earbuds) { overlays = it(overlays) } } } } }
    }

    private val phone get() = rule.onNodeWithContentDescription("Chat phone volume")

    @Test
    fun aSwipeOrTapAwayFromTheThumbDoesNotMoveIt() {
        show(earbuds = true)
        phone.performTouchInput { swipe(Offset(width * 0.05f, centerY), Offset(width * 0.95f, centerY), 300) }
        phone.performTouchInput { swipe(Offset(width * 0.95f, centerY), Offset(width * 0.05f, centerY), 300) }
        phone.performTouchInput { click(Offset(width * 0.9f, centerY)) }
        rule.waitForIdle()
        assertEquals(0.5f, overlays[0].volume, 0f)
    }

    @Test
    fun aTapNearTheThumbDoesNotJumpIt() {
        show(earbuds = true)
        phone.performTouchInput { click(Offset(centerX + 20.dp.toPx(), centerY)) }
        phone.performTouchInput { click(Offset(centerX - 20.dp.toPx(), centerY)) }
        rule.waitForIdle()
        assertEquals(0.5f, overlays[0].volume, 0f)
    }

    @Test
    fun aDragFromTheThumbMovesItInFivePercentSteps() {
        show(earbuds = true)
        phone.performTouchInput { swipe(center, Offset(width * 0.9f, centerY), 300) }
        rule.waitForIdle()
        val v = overlays[0].volume
        assertTrue("moved: $v", v > 0.6f)
        assertEquals(snapVolume(v), v, 0f)
    }

    @Test
    fun talkBackStillSetsTheVolume() {
        show(earbuds = true)
        phone.performSemanticsAction(SemanticsActions.SetProgress) { it(0.3f) }
        rule.waitForIdle()
        assertEquals(0.3f, overlays[0].volume, 1e-6f)
    }

    @Test
    fun anOldSavedLevelStillShows() {
        show(earbuds = true, volume = 0.37f)
        rule.onNodeWithText("37%").assertExists()
    }

    @Test
    fun onlyViewersHidesThePhoneSliderEvenWithEarbuds() {
        show(earbuds = true, mode = STREAM_ONLY)
        phone.assertDoesNotExist()
        rule.onNodeWithContentDescription("Chat stream volume").assertExists()
    }

    @Test
    fun bothWithoutEarbudsWarnsThatTheSpeakerPlays() {
        show(earbuds = false)
        rule.onNodeWithText(SPEAKER_WARNING).assertExists()
    }

    @Test
    fun noSpeakerWarningWithEarbuds() {
        show(earbuds = true)
        rule.onAllNodesWithText(SPEAKER_WARNING).assertCountEquals(0)
    }

    @Test
    fun noSpeakerWarningInOnlyViewers() {
        show(earbuds = false, mode = STREAM_ONLY)
        rule.onAllNodesWithText(SPEAKER_WARNING).assertCountEquals(0)
    }

    @Test
    fun theDropdownNamesTheOverlayAndOnlyMeHidesTheStreamSlider() {
        show(earbuds = true, mode = STREAM_ONLY)
        rule.onNodeWithContentDescription("Chat sound: Only viewers").performClick()
        rule.onNodeWithText("Only me").performClick()
        rule.waitForIdle()
        assertEquals(MIC_ONLY, overlays[0].soundMode)
        rule.onNodeWithContentDescription("Chat sound: Only me").assertExists()
        rule.onAllNodesWithContentDescription("Chat stream volume").assertCountEquals(0)
        phone.assertExists()
    }
}
