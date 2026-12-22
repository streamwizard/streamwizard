package com.streamwizard.irl.ui.screens.settings

import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-368: the portrait tab row scrolled and hid Overlays and Account on a 360 dp phone. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-port")
class SettingsTabsTest {
    @get:Rule
    val rule = createComposeRule()

    private fun shell(landscape: Boolean, fontScale: Float = 1f) = rule.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = fontScale)) {
            StreamWizardTheme(darkTheme = true) {
                SettingsShell(landscape = landscape, onBack = {}) { tab -> Text("Body of ${tab.label}") }
            }
        }
    }

    /** SWIRL-491: seven tabs at a large font: whole labels in a scrolling row, never cut. */
    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE) // real text widths
    fun sevenTabsAtLargeFontScrollWithWholeLabels() {
        shell(landscape = false, fontScale = 2f)
        for (t in SettingsTab.entries) {
            val node = rule.onNodeWithText(t.label).performScrollTo().assertIsDisplayed()
            val layouts = mutableListOf<TextLayoutResult>()
            node.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
            layouts.single().let { assertTrue("${t.label} cut", it.size.width >= kotlin.math.ceil(it.multiParagraph.intrinsics.maxIntrinsicWidth)) }
            assertEquals("${t.label} on one line", 1, layouts.single().lineCount)
            node.performClick()
            rule.onNodeWithText("Body of ${t.label}").assertIsDisplayed()
        }
    }

    @Test
    fun allSevenTabsFitAt360dpAndEachOpensItsContent() {
        shell(landscape = false)
        assertTrue(SettingsTab.entries.map { it.label } == listOf("Video", "Audio", "Network", "Chat", "Overlays", "Switcher", "Account"))
        for (t in SettingsTab.entries) {
            val node = rule.onNodeWithText(t.label).assertIsDisplayed().assertHasClickAction()
            val b = node.getUnclippedBoundsInRoot()
            assertTrue("${t.label} inside 360 dp: $b", b.left >= 0.dp && b.right <= 360.dp)
            node.performClick()
            rule.onNodeWithText("Body of ${t.label}").assertIsDisplayed()
        }
    }

    @Test
    fun theRealTabsRenderAndAdvancedOpens() {
        val state = SettingsState(maxBitrateKbps = 4_000, streamRunning = true, streamDelayMs = 7_500)
        rule.setContent {
            StreamWizardTheme(darkTheme = true) {
                SettingsShell(landscape = false, onBack = {}) { tab ->
                    SettingsTabColumn(state.streamRunning) {
                        when (tab) {
                            SettingsTab.VIDEO -> {
                                VideoTab(state, {}, {}, {})
                                SettingsAdvanced("More") { VideoAdvanced(state, {}, {}); DisplayOptions(state, {}, {}, {}) }
                            }
                            SettingsTab.AUDIO -> AudioTab(state, {}, {}, {}, {}, {})
                            SettingsTab.NETWORK -> {
                                NetworkTab(state, { _, _ -> }, {}, {}, {}, {}, {})
                                SettingsAdvanced("More") { StreamDelayAdvanced(state, {}, {}) }
                            }
                            else -> Text("Body of ${tab.label}")
                        }
                    }
                }
            }
        }
        rule.onNodeWithText("You're live", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Custom: 4 Mbit/s", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Max video bitrate").assertDoesNotExist()
        rule.onNodeWithText("Advanced").performClick()
        rule.onNodeWithText("Max video bitrate").assertExists()
        rule.onNodeWithText("Temperature").assertExists()
        rule.onNodeWithText("Audio").performClick()
        rule.onNodeWithText("Audio bitrate").assertIsDisplayed()
        rule.onNodeWithText("Network").performClick()
        rule.onNodeWithText("Wi-Fi max share", substring = true).assertExists()
        rule.onNodeWithText("USB / Ethernet max share", substring = true).assertDoesNotExist()
        // SWIRL-374: a custom delay shows where it is set; locked while live.
        rule.onNodeWithText("Custom: 7.5 s (set under Advanced). Change after Stop.").assertExists()
        rule.onNodeWithText("Custom delay").assertDoesNotExist()
        rule.onNodeWithText("Advanced").performScrollTo().performClick() // below the fold at 640 dp
        rule.onNodeWithText("Custom delay").assertExists()
        rule.onNodeWithText("Auto-grow delay").assertExists() // SWIRL-392
        rule.onNodeWithText("Change after Stop.").assertExists()
    }

    @Test
    fun landscapeSideNavSwitchesTabs() {
        shell(landscape = true)
        rule.onNodeWithText("Body of Video").assertIsDisplayed()
        rule.onNodeWithText("Account").performClick()
        rule.onNodeWithText("Body of Account").assertIsDisplayed()
    }
}
