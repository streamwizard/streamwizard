package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.DpRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * SWIRL-491: the switcher line with real layout, at 915 x 412 and 780 x 360 dp landscape and one
 * portrait phone, with the chat small, large, hidden and on the right, at font scale 1.0, 1.5 and
 * 2.0: "Holding Cam 2" and Release show, clear of the plates, the chat, the rail and the mic meter.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SwitcherPlacementLayoutTest(private val qualifiers: String, private val chat: TestChat, private val fontScale: Float) {
    @get:Rule val rule = createComposeRule()
    private val fixture = SwitcherLineTestFixture(rule)

    @Test
    fun `title and button show, clear of everything else`() {
        RuntimeEnvironment.setQualifiers(qualifiers)
        fixture.show(chat, fontScale)
        val density = rule.onRoot().fetchSemanticsNode().layoutInfo.density.density
        val title = bounds(rule.onNodeWithText("Holding Cam 2", useUnmergedTree = true).getUnclippedBoundsInRoot())
        // 780 x 360 at font scale 2.0 with the chat on the right: no place has room for the button (title and detail show).
        val noButtonRoom = qualifiers.startsWith("w780") && chat == TestChat.RIGHT && fontScale == 2.0f
        val button = if (noButtonRoom) null else bounds(rule.onNodeWithText("Release").getUnclippedBoundsInRoot())
        val detail = rule.onAllNodesWithText("The switcher waits", substring = true, useUnmergedTree = true).fetchSemanticsNodes()
            .singleOrNull()?.let { bounds(rule.onNodeWithText("The switcher waits", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()) }
        // The plate: its parts and its padding (14 x 10 dp).
        val plate = listOfNotNull(title, button, detail).reduce { a, b -> Rect(minOf(a.left, b.left), minOf(a.top, b.top), maxOf(a.right, b.right), maxOf(a.bottom, b.bottom)) }.let { Rect(it.left - 14, it.top - 10, it.right + 14, it.bottom + 10) }
        val screen = bounds(rule.onRoot().getUnclippedBoundsInRoot())
        assertTrue("$case: plate $plate off screen $screen", plate.left >= screen.left && plate.right <= screen.right && plate.top >= screen.top && plate.bottom <= screen.bottom)
        val others = buildMap {
            put("status plate", bounds(rule.onNode(SemanticsMatcher("status plate") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Hide stream info" }).getUnclippedBoundsInRoot()))
            put("phone plate", bounds(rule.onNodeWithText("64 %").getUnclippedBoundsInRoot()))
            put("mic meter", bounds(rule.onNodeWithContentDescription("Microphone level: no audio").getUnclippedBoundsInRoot()))
            put("links plate", bounds(rule.onNode(SemanticsMatcher("links") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Link details" }).getUnclippedBoundsInRoot()))
            if (rule.onAllNodesWithTag("chat").fetchSemanticsNodes().isNotEmpty()) put("chat", bounds(rule.onNodeWithTag("chat").getUnclippedBoundsInRoot()))
            fixture.mark(SwitcherMark.RAIL, density)?.let { put("rail", it) }
        }
        assertEquals("$case: chat shown", chat != TestChat.HIDDEN, "chat" in others)
        for ((what, r) in others) assertFalse("$case: plate $plate over the $what $r", plate.overlaps(r))
    }

    private val case get() = "$qualifiers chat=$chat font=$fontScale"

    private fun bounds(r: DpRect) = Rect(r.left.value, r.top.value, r.right.value, r.bottom.value)

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1} {2}")
        fun cases(): List<Array<Any>> = buildList {
            for (q in listOf("w915dp-h412dp-land", "w780dp-h360dp-land")) {
                for (c in TestChat.entries) for (f in listOf(1.0f, 1.5f, 2.0f)) add(arrayOf(q, c, f))
            }
            for (f in listOf(1.0f, 2.0f)) add(arrayOf<Any>("w412dp-h915dp-port", TestChat.SMALL, f))
        }
    }
}
