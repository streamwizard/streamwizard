package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-515: a tool's panel, laid out for real on the S24's landscape screen, sits beside the selected PiP, never on it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
class RailFlyoutTest {
    @get:Rule
    val rule = createComposeRule()

    // The 683 x 384 frame between 74.67 dp gutters; the default PiP at its bottom right, in screen dp.
    private val gutter = 74.67f
    private val pip = Rect(gutter + 0.64f * 682.67f, 0.64f * 384f, gutter + 0.97f * 682.67f, 0.97f * 384f)

    private fun show(open: Flyout, look: PipLook = PipLook(shape = PipShape.ROUNDED, border = 0xFFFAFAFA)) = rule.setContent {
        StreamWizardTheme {
            Box(Modifier.size(832.dp, 384.dp)) {
                val tools = listOf(RailItem("Done", {})) + pipTools(look, false, {}, {}, {}, pipOn = true, frontBig = false, onSwap = {}, aspect = 16f / 9f)
                OpenFlyout(open, emptyList<RailItem>() to 0, tools to 3, vertical = true, gutter = gutter.dp, item = pip) {}
            }
        }
    }

    private fun bounds(node: androidx.compose.ui.test.SemanticsNodeInteraction) = node.getUnclippedBoundsInRoot().let { Rect(it.left.value, it.top.value, it.right.value, it.bottom.value) }

    @Test
    fun `the Look panel opens left of the PiP, never on it`() {
        show(Flyout.LOOK)
        val close = bounds(rule.onNodeWithContentDescription("Close"))
        val shape = bounds(rule.onNodeWithText("Shape"))
        assertTrue("$close", close.right <= pip.left - 8f + 0.5f)
        assertTrue("$shape", shape.right <= pip.left && shape.left >= gutter)
        rule.onNodeWithContentDescription("Corners").assertExists()
        rule.onNodeWithText("Square").assertExists()
    }

    @Test
    fun `the Opacity panel opens above the PiP`() {
        show(Flyout.OPACITY)
        val close = bounds(rule.onNodeWithContentDescription("Close"))
        // Up to the rail buttons' inner side (a little over the frame's edge), never on them.
        assertTrue("$close", close.bottom <= pip.top - 8f + 0.5f && close.right <= 832f - gutter / 2 - 24f - 8f + 0.5f)
        rule.onNodeWithContentDescription("Opacity").assertExists()
    }
}
