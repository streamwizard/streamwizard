package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.switcher.SwitcherEditor
import com.streamwizard.irl.switcher.SwitcherReach
import com.streamwizard.irl.switcher.SwitcherResult
import com.streamwizard.irl.switcher.SwitcherSettingsTest
import com.streamwizard.irl.switcher.parseSwitcherSettings
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What a save did is on the screen without scrolling, on an S24 sideways and upright, also during a stream. */
@RunWith(RobolectricTestRunner::class)
// Real text measuring: the default mode makes every letter 1 px wide.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SwitcherTabFitTest {
    @get:Rule val rule = createComposeRule()

    private val settings = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!
    private val texts = listOf(
        SwitcherEditor.SAVED,
        SwitcherEditor.failureText(SwitcherResult.NoPlan),
        SwitcherEditor.failureText(SwitcherResult.RateLimited),
    )

    private fun check() {
        var edit by mutableStateOf(SwitcherEditor.State())
        rule.setContent {
            StreamWizardTheme(darkTheme = true) {
                // Robolectric draws no system bars; the phone has a status bar and a gesture bar.
                Box(Modifier.padding(top = 28.dp, bottom = 20.dp)) {
                    SettingsShell(landscape = isLandscape(), onBack = {}, startTab = SettingsTab.SWITCHER) {
                        SwitcherTabContent(settings, SwitcherReach.OK, edit, streamRunning = true, onRetry = {}, onPick = {}, onStep = {})
                    }
                }
            }
        }
        for (text in texts) {
            edit = SwitcherEditor.State(message = text)
            rule.waitForIdle()
            val status = rule.onNodeWithText(text).assertIsDisplayed()
            assertEquals("$text is cut off", status.getUnclippedBoundsInRoot(), status.getBoundsInRoot())
            assertTrue("$text is off screen", status.getUnclippedBoundsInRoot().bottom <= rule.onRoot().getUnclippedBoundsInRoot().bottom - 20.dp)
        }
        // The last control still comes out from under it.
        val more = rule.onNodeWithContentDescription("More seconds").performScrollTo().assertIsDisplayed()
        assertTrue(more.getBoundsInRoot().bottom <= rule.onNodeWithText(texts.last()).getBoundsInRoot().top)
    }

    private fun isLandscape() = RuntimeEnvironment.getApplication().resources.configuration.let { it.screenWidthDp > it.screenHeightDp }

    @Test @Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
    fun `sideways`() = check()

    @Test @Config(sdk = [35], qualifiers = "w384dp-h832dp-port")
    fun `upright`() = check()
}
