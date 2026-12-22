package com.streamwizard.irl.ui.screens

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.provider.Settings
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Battery help (SWIRL-303): steps per brand, the settings pages they open, the screen. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BatteryHelpScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val app = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun `every phone gets the optimisation step, then its brand's own`() {
        fun pages(brand: String) = batteryHelpSteps(brand).map { it.page }
        assertEquals(listOf(SettingsPage.BATTERY_OPTIMISATION), pages("Google"))
        assertEquals(listOf(SettingsPage.BATTERY_OPTIMISATION, SettingsPage.NEVER_SLEEPING), pages("samsung"))
        assertEquals(listOf(SettingsPage.BATTERY_OPTIMISATION, SettingsPage.AUTOSTART, SettingsPage.APP_INFO), pages("Xiaomi"))
        assertEquals(listOf(SettingsPage.BATTERY_OPTIMISATION, SettingsPage.APP_INFO), pages("OnePlus"))
        assertEquals(pages("OnePlus"), pages("OPPO"))
        val samsung = batteryHelpSteps("samsung")[1]
        assertTrue(samsung.body.contains("Never sleeping apps") && samsung.body.contains("Deep sleeping apps"))
    }

    @Test
    fun `each page falls back to app info, then the settings home`() {
        val actions = settingsIntents(SettingsPage.BATTERY_OPTIMISATION, "com.example").map { it.action }
        assertEquals(listOf(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS, Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Settings.ACTION_SETTINGS), actions)
        assertEquals("package:com.example", settingsIntents(SettingsPage.APP_INFO, "com.example").first().data.toString())
        assertEquals("no app info twice", 2, settingsIntents(SettingsPage.APP_INFO, "com.example").size)
        val samsung = settingsIntents(SettingsPage.NEVER_SLEEPING, "com.example")
        assertEquals("Samsung's documented never sleeping list", "com.samsung.android.sm.ACTION_OPEN_CHECKABLE_LISTACTIVITY", samsung[0].action)
        assertEquals("com.samsung.android.lool", samsung[0].`package`)
        assertEquals(2, samsung[0].getIntExtra("activity_type", -1))
        assertEquals("then the system battery page", Intent.ACTION_POWER_USAGE_SUMMARY, samsung[1].action)
        assertEquals(listOf(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Settings.ACTION_SETTINGS), samsung.drop(2).map { it.action })
        assertEquals("com.miui.securitycenter", settingsIntents(SettingsPage.AUTOSTART, "com.example").first().component?.packageName)
    }

    @Test
    fun `a missing or closed page opens the next one`() {
        val started = mutableListOf<String?>()
        val phone = object : ContextWrapper(app) {
            override fun startActivity(intent: Intent) {
                when {
                    intent.component != null -> throw SecurityException("not exported")
                    intent.action == Settings.ACTION_APPLICATION_DETAILS_SETTINGS -> throw ActivityNotFoundException()
                    else -> started += intent.action
                }
            }
        }
        openSettings(phone, SettingsPage.AUTOSTART)
        assertEquals(listOf(Settings.ACTION_SETTINGS), started)
    }

    @Test
    fun `seen is saved`() {
        assertFalse(batteryHelpSeen(app))
        markBatteryHelpSeen(app)
        assertTrue(batteryHelpSeen(app))
    }

    @Test
    fun `the screen shows the Samsung steps, Done when exempt, and its buttons work`() {
        val opened = mutableListOf<SettingsPage>()
        var continued = false
        rule.setContent {
            StreamWizardTheme {
                BatteryHelpContent(batteryHelpSteps("samsung"), optimisationOff = true, firstRun = true, onOpen = { opened += it }, onBack = {}, onContinue = { continued = true })
            }
        }
        rule.onNodeWithText("Done").assertIsDisplayed()
        rule.onNodeWithText("Open never sleeping apps").performScrollTo().performClick()
        assertEquals(listOf(SettingsPage.NEVER_SLEEPING), opened)
        rule.onNodeWithText("Continue").performClick()
        assertTrue(continued)
        rule.onNodeWithText("You find this again", substring = true).assertIsDisplayed()
    }

    @Test
    fun `from Settings the button says Done and there is no find-it-again hint`() {
        rule.setContent {
            StreamWizardTheme {
                BatteryHelpContent(batteryHelpSteps("Google"), optimisationOff = false, firstRun = false, onOpen = {}, onBack = {}, onContinue = {})
            }
        }
        rule.onNodeWithText("Done").assertIsDisplayed()
        rule.onNodeWithText("You find this again", substring = true).assertDoesNotExist()
    }

    @Test
    fun `the first-run help is skipped only when every step is reportable and done`() {
        assertTrue(allStepsDone(batteryHelpSteps("Google"), optimisationOff = true))
        assertFalse(allStepsDone(batteryHelpSteps("Google"), optimisationOff = false))
        assertFalse("Samsung's never sleeping list cannot be read", allStepsDone(batteryHelpSteps("samsung"), optimisationOff = true))
        assertFalse(allStepsDone(batteryHelpSteps("Xiaomi"), optimisationOff = true))
    }

    @Test
    @Config(qualifiers = "w853dp-h384dp-land")
    fun `in landscape the Continue button sits beside the steps, not over them`() {
        var fontScale by mutableFloatStateOf(1f)
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                StreamWizardTheme {
                    BatteryHelpContent(batteryHelpSteps("samsung"), optimisationOff = false, firstRun = true, onOpen = {}, onBack = {}, onContinue = {})
                }
            }
        }
        for (scale in listOf(1f, 1.3f)) {
            fontScale = scale
            val goOn = rule.onNodeWithText("Continue").assertIsDisplayed().getUnclippedBoundsInRoot()
            val root = rule.onRoot().getUnclippedBoundsInRoot()
            val texts = listOf("Step 1", "Battery optimisation off", "Show all apps", "Open battery list", "Step 2", "Never sleeping apps", "Add StreamWizard Live to Never", "Open never sleeping apps")
            for (text in texts) {
                // Whole words for titles: "Never sleeping apps" is also inside the step 2 body.
                val node = rule.onNodeWithText(text, substring = text.startsWith("Show") || text.startsWith("Add"))
                    .performScrollTo().assertIsDisplayed().getUnclippedBoundsInRoot()
                assertTrue("$text at font scale $scale is under Continue", node.right <= goOn.left)
                assertTrue("$text at font scale $scale is cut off", node.top >= root.top && node.bottom <= root.bottom)
            }
            rule.onNodeWithText("You find this again", substring = true).assertIsDisplayed()
        }
    }
}
