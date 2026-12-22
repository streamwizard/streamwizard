package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.ProcessingSupport
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-112 ([StabilisationControls] and [SwitchRow]): the stabilisation switches were clipped and wrapped one letter per line in landscape. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SwitchRowTest {
    @get:Rule
    val rule = createComposeRule()

    private val eis = "Electronic stabilisation (applies at next stream start)"
    private val ois = "Optical stabilisation"

    /** The landscape control panel is narrow: 260 dp holds the long label only by wrapping it. */
    private fun panel(width: Int) = rule.setContent {
        val state = CameraUiState(processingSupport = ProcessingSupport(electronicStabilization = true, opticalStabilization = true))
        // The stabilisation section only reads state and calls updateProcessing; a proxy stands in for the rest.
        val camera = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(CameraControl::class.java)) { _, _, _ -> null } as CameraControl
        Column(Modifier.width(width.dp)) { StabilisationControls(state, camera) }
    }

    @Test
    fun bothSwitchesAndLabelsStayInsideNarrowPanel() {
        panel(width = 260)
        rule.onNodeWithText(eis).assertIsDisplayed()
        rule.onNodeWithText(ois).assertIsDisplayed()
        val switches = rule.onAllNodes(isToggleable())
        assertEquals(2, switches.fetchSemanticsNodes().size)
        for (i in 0..1) {
            val b = switches[i].getUnclippedBoundsInRoot()
            assertTrue("switch $i inside panel: $b", b.left >= 0.dp && b.right <= 260.dp)
        }
    }

    @Test
    fun opticalLabelStaysOnOneLineNotOneLetterPerLine() {
        panel(width = 260)
        val b = rule.onNodeWithText(ois).getUnclippedBoundsInRoot()
        assertTrue("label wide enough: $b", b.width >= 100.dp)
        assertTrue("label at most 2 lines high: $b", b.height <= 40.dp)
    }

    @Test
    fun longLabelWrapsInsideItsRow() {
        panel(width = 260)
        val b = rule.onNodeWithText(eis).getUnclippedBoundsInRoot()
        assertTrue("label right edge inside panel: $b", b.right <= 260.dp)
    }
}
