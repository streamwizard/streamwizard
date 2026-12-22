package com.streamwizard.irl.chat

/** Chat text size (SWIRL-433); MEDIUM is the 15 sp the chat had before. */
enum class ChatTextSize(val sp: Int, val label: String) {
    SMALL(13, "Small"),
    MEDIUM(15, "Medium"),
    LARGE(18, "Large"),
    EXTRA_LARGE(22, "Extra large"),
}

/** Which channels of a shared chat show. */
enum class OtherChannels(val label: String) { ALL("All channels"), ONLY_MINE("Only mine") }

/** Which edge the live chat sits on (SWIRL-437); RIGHT sits left of the control rail. */
enum class ChatSide(val label: String) { LEFT("Left"), RIGHT("Right") }

/**
 * What the built-in chat shows and how (SWIRL-433), saved by `ChatSettingsPrefs`. Applied when a
 * line is drawn ([visibleLines], `ChatLineText`): the feed keeps every line, so a switch also
 * changes lines already shown. All on by default but [dimOtherChannels].
 */
data class ChatSettings(
    val textSize: ChatTextSize = ChatTextSize.MEDIUM,
    val side: ChatSide = ChatSide.LEFT,
    val badges: Boolean = true,
    /** Profile pictures. */
    val avatars: Boolean = true,
    /** Off: Twitch emotes load their static image, 7TV/BTTV/FFZ their first frame. Not GIFs: [gifs]. */
    val animatedEmotes: Boolean = true,
    /** Off: a GIF's alt text instead of the image. */
    val gifs: Boolean = true,
    /** Off: a 7TV/BTTV/FFZ emote shows as its word. */
    val thirdPartyEmotes: Boolean = true,
    val follows: Boolean = true,
    /** New subs, resubs, Prime and gift upgrades. */
    val subs: Boolean = true,
    /** Gift subs, community gifts, pay it forward. */
    val gifts: Boolean = true,
    val raids: Boolean = true,
    val cheers: Boolean = true,
    val announcements: Boolean = true,
    /** The "@ Mentions you" tag and bar. */
    val mentions: Boolean = true,
    /** Hides [DEFAULT_BOTS] and [extraBots], by display name, any case. */
    val hideBots: Boolean = true,
    val extraBots: List<String> = emptyList(),
    /** Hides viewer messages that start with `!` (SWIRL-434). */
    val hideCommands: Boolean = true,
    val otherChannels: OtherChannels = OtherChannels.ALL,
    /** The "⇄ name" tag on lines from another channel of a shared chat. */
    val channelTag: Boolean = true,
    /** Lines from another channel drawn fainter; only with [channelTag] on, so brightness is never the only sign. */
    val dimOtherChannels: Boolean = false,
    /** Subs, raids, ... of the other channels of a shared chat. */
    val otherChannelEvents: Boolean = true,
) {
    companion object {
        val DEFAULT_BOTS = listOf("Nightbot", "StreamElements", "Streamlabs", "Moobot", "Fossabot")
    }
}
