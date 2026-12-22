package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.FocusExposure
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import java.lang.reflect.Proxy
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-437: with the live chat on the right, the EV row goes to the bottom start; else it stays by the rail. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
class CameraFocusOverlayTest {
    @get:Rule val rule = createComposeRule()

    // Nothing is called: the row is only drawn.
    private val camera = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(CameraControl::class.java)) { _, _, _ -> null } as CameraControl

    private fun autoButtonCenterX(atStart: Boolean): Float {
        rule.setContent {
            StreamWizardTheme {
                Box(Modifier.size(915.dp, 412.dp)) {
                    CameraFocusOverlay(CameraUiState(focus = FocusExposure(evIndex = 1)), camera, evEndInset = { 16.dp }, evAtStart = atStart)
                }
            }
        }
        return rule.onNodeWithContentDescription("Back to auto focus and exposure").fetchSemanticsNode().boundsInRoot.center.x
    }

    @Test
    fun `at start the EV row is on the left half`() {
        val x = autoButtonCenterX(atStart = true)
        assertTrue("x $x", x < with(rule.density) { 915.dp.toPx() } / 2)
    }

    @Test
    fun `by default the EV row is on the right half`() {
        val x = autoButtonCenterX(atStart = false)
        assertTrue("x $x", x > with(rule.density) { 915.dp.toPx() } / 2)
    }
}
