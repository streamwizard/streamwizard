package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.ui.state.ToggleableState
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.ui.screens.LocalSayWhy
import com.streamwizard.irl.ui.screens.MIC_AFTER_STOP
import com.streamwizard.irl.ui.screens.MicChoicePicker
import com.streamwizard.irl.ui.screens.NOT_AVAILABLE
import com.streamwizard.irl.ui.screens.SAY_WHY
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-378: a tap on a greyed settings control says why in the snackbar, never a silent dead tap. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SettingsSayWhyTest {
    @get:Rule val rule = createComposeRule()

    private val toggles = mutableListOf<Boolean>()
    private val picked = mutableListOf<String>()

    /** [content] with a snackbar fed like SettingsScreen's. */
    private fun show(content: @Composable () -> Unit) = rule.setContent {
        StreamWizardTheme {
            val snackbar = remember { SnackbarHostState() }
            val scope = rememberCoroutineScope()
            Box {
                CompositionLocalProvider(LocalSayWhy provides { text -> scope.launch { snackbar.showSnackbar(text) } }) { Column { content() } }
                SnackbarHost(snackbar)
            }
        }
    }

    @Test
    fun `a tap on a greyed switch row shows its reason in the snackbar`() {
        val reason = "Switch on “Show on camera view” first."
        show { SettingsSwitchRow("Send with stream", false, { toggles += it }, supporting = reason, enabled = false) }
        rule.onAllNodesWithText(reason, useUnmergedTree = true).assertCountEquals(1)
        rule.onNodeWithText("Send with stream").performClick()
        rule.waitForIdle()
        assertTrue("the switch did not change", toggles.isEmpty())
        // The row's own text and the snackbar.
        rule.onAllNodesWithText(reason, useUnmergedTree = true).assertCountEquals(2)
    }

    @Test
    fun `a greyed switch row keeps a Say why click for TalkBack`() {
        show { SettingsSwitchRow("Send with stream", false, { toggles += it }, supporting = "Why", enabled = false) }
        val row = rule.onNodeWithText("Send with stream")
        row.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, NOT_AVAILABLE))
        row.assert(SemanticsMatcher.expectValue(SemanticsProperties.ToggleableState, ToggleableState.Off))
        assertEquals(SAY_WHY, row.fetchSemanticsNode().config[SemanticsActions.OnClick].label)
    }

    @Test
    fun `a tap on a disabled chip shows that option's reason`() {
        show {
            SettingsChoiceRow(
                "Frame rate", listOf("30 fps", "60 fps"), "30 fps", { it }, { picked += it },
                enabled = { it == "30 fps" }, reason = { if (it == "60 fps") "Not at 60 fps on this camera" else null },
            )
        }
        // One TalkBack node: the chip's name and the reason.
        rule.onNodeWithContentDescription("Frame rate: 60 fps, Not at 60 fps on this camera").performClick()
        rule.waitForIdle()
        assertTrue("nothing picked", picked.isEmpty())
        rule.onNodeWithText("Not at 60 fps on this camera").assertExists()
    }

    @Test
    fun `an enabled switch row still toggles`() {
        show { SettingsSwitchRow("Noise reduction", false, { toggles += it }) }
        rule.onNodeWithText("Noise reduction").performClick()
        assertEquals(listOf(true), toggles)
    }

    @Test
    fun `an enabled control inside SayWhyBox still gets its tap`() {
        var saves = 0
        show { SayWhyBox(null, "Save") { OutlinedButton(onClick = { saves++ }) { Text("Save") } } }
        rule.onNodeWithText("Save").performClick()
        assertEquals(1, saves)
    }

    @Test
    fun `a tap on the greyed mic picker says change the mic after Stop`() {
        show { MicChoicePicker(MicChoice.AUTO, listOf(MicChoice.AUTO), enabled = false, onSelect = {}) }
        rule.onAllNodesWithText(MIC_AFTER_STOP).assertCountEquals(0)
        rule.onNodeWithContentDescription("Microphone: ${MicChoice.AUTO.label}, $MIC_AFTER_STOP").performClick()
        rule.waitForIdle()
        rule.onNodeWithText(MIC_AFTER_STOP).assertExists()
    }
}
