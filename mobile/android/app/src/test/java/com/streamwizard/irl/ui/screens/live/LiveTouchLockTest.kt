package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Density
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.VolumeKeyZoom
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The live view as on the S24 (landscape, font scale 1.3); the preview counts its taps and long presses. */
private class LiveHarness(private val rule: ComposeContentTestRule) {
    var previewGestures = 0
    var previewLocked: Boolean? = null
    val state = mutableStateOf(previewState(trouble = false))

    fun show(touchLock: Boolean = true, restoration: StateRestorationTester? = null) {
        val content = @Composable {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) {
                StreamWizardTheme {
                    LiveLayout(
                        state = state.value,
                        health = PhoneHealth(64, 38.0),
                        canFlip = true,
                        onFlip = {},
                        torchSupported = true,
                        torchOn = false,
                        onToggleTorch = {},
                        onGoLive = {},
                        onStop = {},
                        onToggleMute = {},
                        onOpenSettings = {},
                        overlay = { Text("mic meter") },
                        touchLock = touchLock,
                    ) { locked ->
                        previewLocked = locked
                        // Stands in for the camera preview: tap to focus, long press AE/AF lock.
                        Box(Modifier.matchParentSize().pointerInput(Unit) { detectTapGestures(onTap = { previewGestures++ }, onLongPress = { previewGestures++ }) })
                    }
                }
            }
        }
        if (restoration != null) restoration.setContent(content) else rule.setContent(content)
    }

    fun unlockControl() = rule.onNodeWithContentDescription(LOCK_PLATE_DESCRIPTION)

    fun unlockByAction() {
        val action = unlockControl().fetchSemanticsNode().config[SemanticsActions.CustomActions].single { it.label == "Unlock" }
        rule.runOnIdle { action.action() }
    }

    /** A tap on the middle of the preview, away from every plate. */
    fun tapPreview() {
        rule.onRoot().performTouchInput { click(center) }
        rule.waitForIdle()
    }

    /** Presses the unlock control for [ms] with a jittering finger; the finger stays down. */
    fun press(ms: Long): Offset {
        val at = unlockControl().fetchSemanticsNode().boundsInRoot.center
        rule.onRoot().performTouchInput { down(0, at) }
        repeat(6) {
            rule.mainClock.advanceTimeBy(ms / 6)
            rule.onRoot().performTouchInput { moveBy(0, Offset(if (it % 2 == 0) 1f else -1f, 0f)) }
        }
        rule.mainClock.advanceTimeBy(100)
        return at
    }
}

/** SWIRL-121: while locked no touch reaches the controls or the preview; after the hold they work. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w891dp-h411dp-land")
class LiveTouchLockTest {
    @get:Rule
    val rule = createComposeRule()
    private val live = LiveHarness(rule)

    @Test
    fun `taps are blocked until the control is held long enough`() {
        live.show()
        live.tapPreview()
        assertEquals(0, live.previewGestures)

        // A short press does not unlock. Manual clock: idle syncs would otherwise run the hold to its end.
        rule.mainClock.autoAdvance = false
        live.press(UNLOCK_HOLD_MS / 2L)
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.advanceTimeBy(UNLOCK_HOLD_MS.toLong())
        live.unlockControl().assertExists()
        assertTrue(VolumeKeyZoom.paused)

        live.press(UNLOCK_HOLD_MS.toLong())
        live.unlockControl().assertDoesNotExist()
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.autoAdvance = true
        assertFalse(VolumeKeyZoom.paused)
        assertEquals(0, live.previewGestures)
        live.tapPreview()
        assertEquals(1, live.previewGestures)
    }

    @Test
    fun `no touch of the unlocking press reaches the preview gestures below`() {
        live.show()
        rule.mainClock.autoAdvance = false
        val at = live.press(UNLOCK_HOLD_MS.toLong())
        live.unlockControl().assertDoesNotExist()
        // Still down after the unlock: a held thumb the touchscreen reports as a second contact
        // at the same spot. It and the first finger must stay away from the preview's long press.
        rule.onRoot().performTouchInput { down(1, at) }
        rule.mainClock.advanceTimeBy(1_000)
        rule.onRoot().performTouchInput { up(1) }
        rule.mainClock.advanceTimeBy(1_000)
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.advanceTimeBy(1_000)
        rule.mainClock.autoAdvance = true
        assertEquals(0, live.previewGestures)

        // Once every finger is up the preview works again.
        live.tapPreview()
        assertEquals(1, live.previewGestures)
    }

    @Test
    fun `the drawer's Lock screen button locks by hand, a 1 s hold does not unlock, 1_2 s does`() {
        live.show(touchLock = false)
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.onNodeWithContentDescription("Lock screen").performScrollTo().performClick()
        live.unlockControl().assertExists()
        rule.onNodeWithContentDescription("Lock screen").assertDoesNotExist()
        live.tapPreview()
        assertEquals(0, live.previewGestures)

        rule.mainClock.autoAdvance = false
        // About 0.9 s in all, well under the 1.2 s: each injected move runs the clock on by a frame too.
        live.press(700)
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.advanceTimeBy(500)
        live.unlockControl().assertExists()
        live.press(1_200)
        live.unlockControl().assertDoesNotExist()
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.autoAdvance = true
        live.tapPreview()
        assertEquals(1, live.previewGestures)
    }

    @Test
    fun `Lock screen works before live too, and the unlock does not carry into the next stream`() {
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.IDLE, streamingSinceUs = null)) }
        live.show()
        live.unlockControl().assertDoesNotExist()
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.onNodeWithContentDescription("Lock screen").performScrollTo().performClick()
        live.unlockControl().assertExists()
        live.unlockByAction()
        live.unlockControl().assertDoesNotExist()
        // Go live with the setting on: the auto-lock comes while starting already, before the stream has a key.
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.STARTING, streamingSinceUs = null)) }
        live.unlockControl().assertExists()
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.STREAMING, streamingSinceUs = 9_000_000)) }
        live.unlockControl().assertExists()
    }

    @Test
    fun `the hand lock ends with the stream and survives process death`() {
        val restoration = StateRestorationTester(rule)
        live.show(touchLock = false, restoration = restoration)
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.onNodeWithContentDescription("Lock screen").performScrollTo().performClick()
        live.unlockControl().assertExists()
        restoration.emulateSavedInstanceStateRestore()
        live.unlockControl().assertExists()

        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.IDLE, streamingSinceUs = null)) }
        rule.waitForIdle()
        live.unlockControl().assertDoesNotExist()
    }

    @Test
    fun `a hand lock before live survives process death`() {
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.IDLE, streamingSinceUs = null)) }
        val restoration = StateRestorationTester(rule)
        live.show(touchLock = false, restoration = restoration)
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.onNodeWithContentDescription("Lock screen").performScrollTo().performClick()
        restoration.emulateSavedInstanceStateRestore()
        live.unlockControl().assertExists()
    }

    @Test
    fun `no lock when the setting is off`() {
        live.show(touchLock = false)
        live.unlockControl().assertDoesNotExist()
        live.tapPreview()
        assertEquals(1, live.previewGestures)
    }

    @Test
    fun `the locked live view hides the controls and keeps the plates`() {
        live.show()
        val hidden = listOf("Stop stream, hold to stop", "Switch camera", "More buttons")
        hidden.forEach { rule.onNodeWithContentDescription(it).assertDoesNotExist() }
        rule.onNodeWithText("mic meter").assertDoesNotExist()
        rule.onNodeWithText("1:24:07").assertExists() // status plate
        assertEquals(true, live.previewLocked)

        live.unlockByAction()
        hidden.forEach { rule.onNodeWithContentDescription(it).assertExists() }
        rule.onNodeWithText("mic meter").assertExists()
        assertEquals(false, live.previewLocked)
    }

    @Test
    fun `the unlock control clears the links plate and the bottom edge`() {
        live.show()
        val control = live.unlockControl().fetchSemanticsNode().boundsInRoot
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val linkRows = rule.onAllNodes(hasContentDescription("of 3 bars", substring = true)).fetchSemanticsNodes()
        assertTrue(linkRows.isNotEmpty())
        linkRows.forEach { assertTrue("links plate overlaps", it.boundsInRoot.right < control.left) }
        val gap = with(rule.density) { (root.bottom - control.bottom).toDp().value }
        assertTrue("control $gap dp from the bottom", gap >= 24f)
    }

    @Test
    fun `an unlock lasts for its stream only`() {
        val restoration = StateRestorationTester(rule)
        live.show(restoration = restoration)
        live.unlockByAction()
        live.unlockControl().assertDoesNotExist()

        // Back from another screen during the same stream: still unlocked.
        restoration.emulateSavedInstanceStateRestore()
        live.unlockControl().assertDoesNotExist()

        // Stopped and started again from another screen, then back: the new stream is locked.
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(streamingSinceUs = 7_000_000)) }
        restoration.emulateSavedInstanceStateRestore()
        live.unlockControl().assertExists()

        // Stop and Go live again on this screen: locked again.
        live.unlockByAction()
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.IDLE, streamingSinceUs = null)) }
        rule.waitForIdle()
        live.state.value = live.state.value.let { it.copy(stream = it.stream.copy(phase = StreamPhase.STREAMING, streamingSinceUs = 9_000_000)) }
        live.unlockControl().assertExists()
    }
}

/** Animations off (animator duration scale 0): the hold still takes [UNLOCK_HOLD_MS]. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w891dp-h411dp-land")
class LiveTouchLockNoAnimationTest {
    @OptIn(ExperimentalTestApi::class)
    @get:Rule
    val rule = createComposeRule(effectContext = object : MotionDurationScale {
        override val scaleFactor = 0f
    })
    private val live = LiveHarness(rule)

    @Test
    fun `a short press does not unlock with animations off`() {
        live.show()
        rule.mainClock.autoAdvance = false
        live.press(300)
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.advanceTimeBy(UNLOCK_HOLD_MS.toLong())
        live.unlockControl().assertExists()

        live.press(UNLOCK_HOLD_MS.toLong())
        live.unlockControl().assertDoesNotExist()
        rule.onRoot().performTouchInput { up(0) }
        rule.mainClock.autoAdvance = true
    }
}
