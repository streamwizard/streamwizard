package com.streamwizard.irl.ui.screens.settings

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.Uri
import coil3.annotation.DelicateCoilApi
import coil3.fetch.Fetcher
import coil3.serviceLoaderEnabled
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.settings.ChatSettingsPrefs
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-433: every control saves at once and the preview follows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp")
class ChatTabTest {
    @get:Rule val rule = createComposeRule()

    private val prefs = ChatSettingsPrefs.inMemory()

    // The preview's images are real CDN URLs: no network in a unit test, every image fails at once (its name shows).
    @OptIn(DelicateCoilApi::class)
    @Before
    fun offline() {
        val failing = Fetcher.Factory<Uri> { _, _, _ -> Fetcher { error("offline") } }
        SingletonImageLoader.setUnsafe(ImageLoader.Builder(RuntimeEnvironment.getApplication()).serviceLoaderEnabled(false).components { add(failing) }.build())
    }

    @After
    fun online() = SingletonImageLoader.reset()

    private fun show() = rule.setContent { StreamWizardTheme { ChatTab(prefs, showChat = true, onShowChat = {}) } }

    private val nightbot get() = rule.onNodeWithText("Nightbot: Follow the socials: !socials", substring = true)

    @Test
    fun `hide bots off saves at once and shows the bot in the preview`() {
        show()
        nightbot.assertDoesNotExist()
        rule.onNodeWithText("Hide bots").performScrollTo().performClick()
        assertFalse(prefs.state.value.hideBots)
        nightbot.assertIsDisplayed()
    }

    @Test
    fun `the preview keeps getting new lines like a live chat`() {
        show()
        val bob = { rule.onAllNodesWithText("Bob followed", substring = true).fetchSemanticsNodes().size }
        val before = bob()
        // The first new line is the first preview line again, at the bottom.
        rule.mainClock.advanceTimeBy(2_000)
        assertTrue(bob() > before)
    }

    @Test
    fun `the show chat switch is on the chat tab`() {
        var shown: Boolean? = null
        rule.setContent { StreamWizardTheme { ChatTab(prefs, showChat = true, onShowChat = { shown = it }) } }
        rule.onNodeWithText("Show chat").performScrollTo().performClick()
        assertEquals(false, shown)
    }

    @Test
    fun `a bot name is added, then removed by its button`() {
        show()
        rule.onNodeWithText("Add a bot name").performScrollTo().performTextInput(" @SoundAlerts ")
        rule.onNodeWithText("Add").performClick()
        assertEquals(listOf("SoundAlerts"), prefs.state.value.extraBots)
        rule.onNodeWithContentDescription("Remove SoundAlerts").performScrollTo().performClick()
        assertEquals(emptyList<String>(), prefs.state.value.extraBots)
    }

    @Test
    fun `the preview says so when the settings hide every line`() {
        prefs.update { ChatSettings(extraBots = PREVIEW_LINES.map { it.name }) }
        show()
        rule.onNodeWithText("Nothing to show with these settings").assertIsDisplayed()
    }

    @Test
    fun `reset to default asks first, then puts the defaults back`() {
        prefs.update { ChatSettings(follows = false, extraBots = listOf("Wizebot")) }
        show()
        rule.onNodeWithText("Reset to default").performScrollTo().performClick()
        rule.onNodeWithText("Reset").performClick()
        assertEquals(ChatSettings(), prefs.state.value)
    }

    @Test
    fun `a typed bot name loses spaces and the at sign, and has no spaces inside`() {
        assertEquals("Nightbot", botName("  @Nightbot "))
        assertNull(botName("   "))
        assertNull(botName("two words"))
        assertEquals(25, botName("x".repeat(40))?.length)
    }
}
