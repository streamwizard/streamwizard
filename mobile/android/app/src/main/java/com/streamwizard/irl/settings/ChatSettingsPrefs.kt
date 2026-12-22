package com.streamwizard.irl.settings

import android.content.Context
import android.content.SharedPreferences
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.ChatSide
import com.streamwizard.irl.chat.ChatTextSize
import com.streamwizard.irl.chat.OtherChannels
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.updateAndGet

/**
 * The saved [ChatSettings] (SWIRL-433), shared by the live chat and the chat settings screen: a
 * change shows on both at once. Not secrets: plain app-private SharedPreferences ([sharedPreferences]).
 */
class ChatSettingsPrefs(load: () -> ChatSettings, private val save: (ChatSettings) -> Unit) {
    private val current = MutableStateFlow(load())
    val state: StateFlow<ChatSettings> = current.asStateFlow()

    fun update(change: (ChatSettings) -> ChatSettings) = save(current.updateAndGet(change))

    fun reset() = update { ChatSettings() }

    companion object {
        /** The live view's file ([LiveViewPrefs.FILE], own "chat_" keys): Reset settings clears it. */
        const val FILE = LiveViewPrefs.FILE

        // One key per field, named after it; the bot names one per line (a name has no line break).
        private val BOOLEANS: List<Pair<String, ChatSettings.() -> Boolean>> = listOf(
            "badges" to { badges }, "avatars" to { avatars }, "animated_emotes" to { animatedEmotes }, "gifs" to { gifs },
            "third_party_emotes" to { thirdPartyEmotes }, "follows" to { follows }, "subs" to { subs }, "gifts" to { gifts },
            "raids" to { raids }, "cheers" to { cheers }, "announcements" to { announcements },
            "mentions" to { mentions },
            "hide_bots" to { hideBots }, "hide_commands" to { hideCommands }, "channel_tag" to { channelTag }, "dim_other_channels" to { dimOtherChannels },
            "other_channel_events" to { otherChannelEvents },
        )

        /** App-private file [FILE] (MODE_PRIVATE); writes are asynchronous. */
        fun sharedPreferences(context: Context): ChatSettingsPrefs {
            val p = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
            return ChatSettingsPrefs({ load(p) }) { s ->
                p.edit().apply {
                    for ((key, get) in BOOLEANS) putBoolean("chat_$key", s.get())
                    putString("chat_text_size", s.textSize.name)
                    putString("chat_side", s.side.name)
                    putString("chat_other_channels", s.otherChannels.name)
                    putString("chat_extra_bots", s.extraBots.joinToString("\n"))
                }.apply()
            }
        }

        private fun load(p: SharedPreferences): ChatSettings {
            val d = ChatSettings()
            val b = BOOLEANS.associate { (key, get) -> key to p.getBoolean("chat_$key", d.get()) }
            return ChatSettings(
                textSize = ChatTextSize.entries.firstOrNull { it.name == p.getString("chat_text_size", null) } ?: d.textSize,
                side = ChatSide.entries.firstOrNull { it.name == p.getString("chat_side", null) } ?: d.side,
                badges = b.getValue("badges"),
                avatars = b.getValue("avatars"),
                animatedEmotes = b.getValue("animated_emotes"),
                gifs = b.getValue("gifs"),
                thirdPartyEmotes = b.getValue("third_party_emotes"),
                follows = b.getValue("follows"),
                subs = b.getValue("subs"),
                gifts = b.getValue("gifts"),
                raids = b.getValue("raids"),
                cheers = b.getValue("cheers"),
                announcements = b.getValue("announcements"),
                mentions = b.getValue("mentions"),
                hideBots = b.getValue("hide_bots"),
                hideCommands = b.getValue("hide_commands"),
                extraBots = p.getString("chat_extra_bots", null).orEmpty().split("\n").filter { it.isNotBlank() },
                otherChannels = OtherChannels.entries.firstOrNull { it.name == p.getString("chat_other_channels", null) } ?: d.otherChannels,
                channelTag = b.getValue("channel_tag"),
                dimOtherChannels = b.getValue("dim_other_channels"),
                otherChannelEvents = b.getValue("other_channel_events"),
            )
        }

        /** For the process only (tests, previews). */
        fun inMemory(): ChatSettingsPrefs {
            var saved = ChatSettings()
            return ChatSettingsPrefs({ saved }, { saved = it })
        }
    }
}
