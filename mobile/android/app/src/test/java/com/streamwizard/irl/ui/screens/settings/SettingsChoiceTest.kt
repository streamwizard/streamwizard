package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-368: one rule for every choice row (text, chips or dropdown), and the PiP corner picker. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SettingsChoiceTest {
    @get:Rule
    val rule = createComposeRule()

    private val picked = mutableListOf<String>()
    private val selectableGroup = SemanticsMatcher.keyIsDefined(SemanticsProperties.SelectableGroup)

    private fun row(options: List<String>, selected: String = options.first()) = rule.setContent {
        StreamWizardTheme(darkTheme = true) {
            Column(Modifier.width(360.dp)) { SettingsChoiceRow("White balance", options, selected, { it }, { picked += it }) }
        }
    }

    @Test
    fun theRule() {
        assertEquals(ChoiceStyle.TEXT, choiceStyle(listOf("30 fps")))
        assertEquals(ChoiceStyle.CHIPS, choiceStyle(listOf("Auto", "50 Hz", "60 Hz")))
        assertEquals("a long label makes a dropdown", ChoiceStyle.DROPDOWN, choiceStyle(listOf("Auto", "Camera default")))
        assertEquals(ChoiceStyle.DROPDOWN, choiceStyle(listOf("A", "B", "C", "D")))
    }

    @Test
    fun oneOptionIsPlainText() {
        row(listOf("30 fps"))
        rule.onNodeWithText("30 fps").assertIsDisplayed()
        rule.onAllNodes(hasClickAction()).assertCountEquals(0)
    }

    @Test
    fun threeShortOptionsAreChipsInASelectableGroupNamedByTheRow() {
        row(listOf("Auto", "50 Hz", "60 Hz"), selected = "50 Hz")
        rule.onAllNodes(selectableGroup).assertCountEquals(1)
        rule.onNodeWithContentDescription("White balance: 50 Hz").assertIsSelected()
        rule.onNodeWithContentDescription("White balance: 60 Hz").performClick()
        assertEquals(listOf("60 Hz"), picked)
    }

    @Test
    fun fiveOptionsAreADropdown() {
        row(listOf("2 Mbit/s", "3 Mbit/s", "4 Mbit/s", "6 Mbit/s", "8 Mbit/s"), selected = "6 Mbit/s")
        rule.onAllNodes(selectableGroup).assertCountEquals(0)
        rule.onNode(SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString("6 Mbit/s"))).assertIsDisplayed()
        rule.onNodeWithContentDescription("White balance", substring = true).performClick()
        rule.onNodeWithText("8 Mbit/s").performClick()
        assertEquals(listOf("8 Mbit/s"), picked)
    }
}
