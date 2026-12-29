package com.streamwizard.irl.ui.screens.live

import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.VolumeKeyZoom
import com.streamwizard.irl.ui.screens.CameraPreviewWithGestures
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import java.lang.reflect.Proxy
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-376: dark screen while streaming; the camera surface goes, overlays, LIVE and trouble stay, a tap wakes. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
class LiveDarkScreenTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val state = mutableStateOf(previewState(trouble = false))
    private var cameraCalls = 0
    private var flips = 0
    private var overlayStarts = 0
    private var overlayStops = 0

    /** Counts every call but [CameraControl.state]: a focus tap or flip that got through. */
    private val cameraState = MutableStateFlow(CameraUiState())
    private val camera = Proxy.newProxyInstance(CameraControl::class.java.classLoader, arrayOf(CameraControl::class.java)) { proxy, method, args ->
        when (method.name) {
            "getState" -> cameraState
            "hashCode" -> System.identityHashCode(proxy)
            "equals" -> proxy === args?.get(0)
            "toString" -> "FakeCamera"
            else -> null.also { cameraCalls++ }
        }
    } as CameraControl

    private fun show(touchLock: Boolean = false) = rule.setContent {
        StreamWizardTheme {
            LiveLayout(
                state = state.value,
                health = PhoneHealth(64, 38.0),
                canFlip = true, onFlip = { flips++ }, torchSupported = true, torchOn = false, onToggleTorch = {},
                onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                overlay = { Text("mic meter") },
                touchLock = touchLock,
            ) {
                // As LiveScreen: the phone overlays sit in belowGestures.
                CameraPreviewWithGestures(VideoSize(1920, 1080), {}, CameraUiState(), camera, surface = !LocalLiveDark.current) {
                    DisposableEffect(Unit) {
                        overlayStarts++
                        onDispose { overlayStops++ }
                    }
                }
            }
        }
    }

    private fun darkButton() = rule.onNodeWithContentDescription("Dark screen")
    private fun openDrawer() {
        rule.onNodeWithContentDescription("More buttons").performClick()
        rule.waitForIdle()
    }

    private fun darkLayer() = rule.onNodeWithContentDescription(DARK_SCREEN_TEXT)
    private fun brightness() = rule.activity.window.attributes.screenBrightness

    private fun surfaceViews(v: View = rule.activity.window.decorView): Int =
        (if (v is SurfaceView) 1 else 0) + ((v as? ViewGroup)?.let { g -> (0 until g.childCount).sumOf { surfaceViews(g.getChildAt(it)) } } ?: 0)

    private fun goDark() {
        openDrawer()
        darkButton().performScrollTo().performClick()
        rule.waitForIdle()
    }

    private fun setPhase(phase: StreamPhase) {
        state.value = state.value.let { it.copy(stream = it.stream.copy(phase = phase)) }
        rule.waitForIdle()
    }

    @Test
    fun `the button shows only while streaming`() {
        show()
        openDrawer()
        darkButton().assertExists()
        setPhase(StreamPhase.IDLE)
        darkButton().assertDoesNotExist()
    }

    @Test
    fun `dark drops only the camera surface, the overlays stay`() {
        show()
        assertEquals(1, surfaceViews())
        goDark()
        darkLayer().assertExists()
        assertEquals("camera surface still there", 0, surfaceViews())
        assertEquals("overlays restarted", 1 to 0, overlayStarts to overlayStops)
        assertTrue(VolumeKeyZoom.paused)
    }

    @Test
    fun `dark dims the window, a tap on a hidden button wakes and presses nothing`() {
        show()
        val flip = rule.onNodeWithContentDescription("Switch camera").fetchSemanticsNode().boundsInRoot.center
        goDark()
        assertEquals(0.01f, brightness())
        rule.onRoot().performTouchInput { click(flip) }
        rule.waitForIdle()
        rule.onRoot().performTouchInput { click(center) }
        rule.waitForIdle()
        darkLayer().assertDoesNotExist()
        assertEquals(0, flips)
        assertEquals(1, surfaceViews())
        assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness())
        assertFalse(VolumeKeyZoom.paused)
    }

    @Test
    fun `a waking tap on the picture does not focus the camera`() {
        show()
        goDark()
        rule.onRoot().performTouchInput { click(center) }
        rule.waitForIdle()
        darkLayer().assertDoesNotExist()
        assertEquals(0, cameraCalls)
    }

    @Test
    fun `the trouble banner shows while dark`() {
        show()
        goDark()
        state.value = state.value.let { it.copy(stream = it.stream.copy(recovery = RecoveryState.WAITING_FOR_NETWORK)) }
        rule.waitForIdle()
        darkLayer().assertExists()
        // The one above the black layer, and the usual one under it.
        rule.onAllNodesWithText(WAITING_FOR_NETWORK_BANNER.title, substring = true).assertCountEquals(2)
    }

    @Test
    fun `dark ends when the stream stops, with the brightness back, and does not come back with the next`() {
        show()
        goDark()
        setPhase(StreamPhase.STOPPING)
        darkLayer().assertDoesNotExist()
        assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness())
        assertEquals(1, surfaceViews())
        setPhase(StreamPhase.STREAMING)
        darkLayer().assertDoesNotExist()
    }

    @Test
    fun `back and the accessibility click wake`() {
        show()
        goDark()
        rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
        darkLayer().assertDoesNotExist()
        goDark()
        darkLayer().performSemanticsAction(SemanticsActions.OnClick)
        darkLayer().assertDoesNotExist()
    }

    /** Unlocked, dark, then a new stream (started elsewhere) locks again under the dark layer. */
    private fun darkOverLock() {
        show(touchLock = true)
        val unlock = rule.onNodeWithContentDescription(LOCK_PLATE_DESCRIPTION).fetchSemanticsNode()
            .config[SemanticsActions.CustomActions].single { it.label == "Unlock" }
        rule.runOnIdle { unlock.action() }
        goDark()
        state.value = state.value.let { it.copy(stream = it.stream.copy(streamingSinceUs = 7_000_000)) }
        rule.waitForIdle()
        darkLayer().assertExists()
        rule.onNodeWithContentDescription(LOCK_PLATE_DESCRIPTION).assertExists()
    }

    @Test
    fun `dark sits above the touch lock, a tap returns to the locked view`() {
        darkOverLock()
        rule.onRoot().performTouchInput { click(center) }
        rule.waitForIdle()
        darkLayer().assertDoesNotExist()
        rule.onNodeWithContentDescription(LOCK_PLATE_DESCRIPTION).assertExists()
        assertTrue("the lock still holds the volume keys", VolumeKeyZoom.paused)
    }

    @Test
    fun `Back over the lock ends dark and keeps the lock`() {
        darkOverLock()
        rule.runOnIdle { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        darkLayer().assertDoesNotExist()
        rule.onNodeWithContentDescription(LOCK_PLATE_DESCRIPTION).assertExists()
    }
}
