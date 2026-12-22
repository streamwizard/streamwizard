package com.streamwizard.irl.settings

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.ChatSide
import com.streamwizard.irl.chat.ChatTextSize
import com.streamwizard.irl.chat.OtherChannels
import com.streamwizard.irl.stream.Diagnostics
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-433: the chat settings survive an app start, and Reset settings clears them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatSettingsPrefsTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    /** Every field off its default. */
    private val changed = ChatSettings(
        ChatTextSize.EXTRA_LARGE, ChatSide.RIGHT, badges = false, avatars = false, animatedEmotes = false, gifs = false, thirdPartyEmotes = false,
        follows = false, subs = false, gifts = false, raids = false, cheers = false, announcements = false,
        mentions = false, hideBots = false, hideCommands = false, extraBots = listOf("SoundAlerts", "Wizebot"),
        otherChannels = OtherChannels.ONLY_MINE, channelTag = false, dimOtherChannels = true, otherChannelEvents = false,
    )

    @Test
    fun `a fresh install has the defaults`() {
        assertEquals(ChatSettings(), ChatSettingsPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `every field is saved and loaded back`() {
        ChatSettingsPrefs.sharedPreferences(context).update { changed }
        assertEquals(changed, ChatSettingsPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `reset puts the defaults back and saves them`() {
        val prefs = ChatSettingsPrefs.sharedPreferences(context)
        prefs.update { changed }
        prefs.reset()
        assertEquals(ChatSettings(), prefs.state.value)
        assertEquals(ChatSettings(), ChatSettingsPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `Reset settings clears the saved chat settings`() {
        ChatSettingsPrefs.sharedPreferences(context).update { changed }
        Diagnostics.resetSettings(context)
        assertEquals(ChatSettings(), ChatSettingsPrefs.sharedPreferences(context).state.value)
    }
}
