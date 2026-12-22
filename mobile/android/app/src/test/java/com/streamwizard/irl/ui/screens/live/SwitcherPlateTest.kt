package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.switcher.SwitcherAction
import com.streamwizard.irl.switcher.SwitcherLine
import com.streamwizard.irl.switcher.SwitcherLineKind
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-491: the switcher plate alone: a 48 dp button, and only the parts the placement lets it show. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SwitcherPlateTest {
    @get:Rule val rule = createComposeRule()

    private val paused = SwitcherLine(
        SwitcherLineKind.PAUSED,
        "Paused, you picked the scene Cam 2",
        "It starts again when you go to one of its own scenes.",
        SwitcherAction.GoBack("s-irl", "IRL"),
    )

    @Test
    fun `the way back is a big enough button`() {
        val taps = mutableListOf<SwitcherAction>()
        rule.setContent { StreamWizardTheme(darkTheme = true) { SwitcherPlate(paused, { taps += it }) } }
        rule.onNodeWithText("Go back to IRL").assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(listOf<SwitcherAction>(SwitcherAction.GoBack("s-irl", "IRL")), taps)
    }

    @Test
    fun `only the parts it is told to show`() {
        rule.setContent { StreamWizardTheme(darkTheme = true) { SwitcherPlate(paused, {}, show = PlateParts(title = true, button = true, detail = false)) } }
        rule.onNodeWithText("Paused, you picked the scene Cam 2", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("Go back to IRL").assertExists()
        rule.onNodeWithText("It starts again when you go to one of its own scenes.").assertDoesNotExist()
    }

    @Test
    fun `no title, nothing at all`() {
        rule.setContent { StreamWizardTheme(darkTheme = true) { SwitcherPlate(paused, {}, show = PlateParts.NONE) } }
        rule.onNodeWithText("Paused, you picked the scene Cam 2", useUnmergedTree = true).assertDoesNotExist()
    }
}
