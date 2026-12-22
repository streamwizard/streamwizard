package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.chat.ChatFlag
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.chat.ChatNotice
import com.streamwizard.irl.chat.ChatPart
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.ChatSide
import com.streamwizard.irl.chat.NoticeKind
import com.streamwizard.irl.chat.twitchEmoteUrl
import com.streamwizard.irl.chat.visibleLines
import com.streamwizard.irl.ui.screens.live.ChatHistory
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay

/**
 * The chat settings' preview (SWIRL-433): fake lines through the same filter and line drawing as
 * the live chat, on the live chat's dark scrim, on the chosen side of a stub of the control rail. A new fake line arrives every [LIVE_EVERY_MS], so the box moves like
 * the live chat and pauses the same way when scrolled; TalkBack reads its lines.
 */
@Composable
internal fun ChatPreview(settings: ChatSettings, modifier: Modifier = Modifier) = Box(modifier.clip(RoundedCornerShape(Radius.lg))) {
    val lines by produceState(PREVIEW_LINES) {
        var n = 0
        while (true) {
            delay(LIVE_EVERY_MS)
            val next = PREVIEW_LINES[n % PREVIEW_LINES.size]
            value = (value + next.copy(id = "${next.id}#${n++}")).takeLast(LIVE_KEEP)
        }
    }
    // Inside the sized box: the theme's surface fills all the room it gets.
    StreamWizardTheme(darkTheme = true) {
        val empty = remember(settings) { visibleLines(PREVIEW_LINES, settings).isEmpty() }
        val right = settings.side == ChatSide.RIGHT
        Box(Modifier.fillMaxSize().background(BACKDROP)) {
            // The control rail's place: Right shows the chat beside it, not under it (SWIRL-437).
            Box(Modifier.align(Alignment.CenterEnd).padding(RAIL_GAP).width(RAIL_STUB).fillMaxHeight().background(SwTheme.colors.scrim, CircleShape))
            Box(
                Modifier.align(if (right) Alignment.BottomEnd else Alignment.BottomStart)
                    .padding(end = if (right) RAIL_STUB + RAIL_GAP * 2 else 0.dp)
                    .fillMaxWidth(CHAT_WIDTH_FRACTION).fillMaxHeight().background(SwTheme.colors.scrim),
                contentAlignment = Alignment.BottomStart,
            ) {
                if (empty) {
                    Text("Nothing to show with these settings", Modifier.align(Alignment.Center).padding(16.dp), color = SwTheme.colors.onScrim, style = liveText(14, 500))
                } else {
                    // Unfiltered: the history filters after its pause, so a switch changes a scrolled preview too.
                    ChatHistory(lines, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp), settings = settings)
                }
            }
        }
    }
}

private const val LIVE_EVERY_MS = 1_500L
private const val LIVE_KEEP = 40
private const val CHAT_WIDTH_FRACTION = 0.72f
private val RAIL_STUB = 12.dp
private val RAIL_GAP = 6.dp

/** A grey like an outdoor camera picture behind the scrim. */
private val BACKDROP = Color(0xFF5A6670)

// Real public images (Twitch, 7TV, GIPHY) so the image switches show something; a failed one shows its name.
private const val MOD_BADGE = "https://static-cdn.jtvnw.net/badges/v1/3267646d-33f0-4b17-b3df-f923a41db1d0/2"
private const val VIP_BADGE = "https://static-cdn.jtvnw.net/badges/v1/b817aba4-fad8-49e2-b88a-7cc744dfa6ec/2"
private const val SUB_BADGE = "https://static-cdn.jtvnw.net/badges/v1/5d9f2208-5dd8-11e7-8513-2ff4adfae661/2"
private const val VERIFIED_BADGE = "https://static-cdn.jtvnw.net/badges/v1/d12a2e27-16f6-41d0-ab77-b780518f00a3/2"
private const val PRIME_BADGE = "https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/2"
private const val AVATAR = "https://static-cdn.jtvnw.net/user-default-pictures-uv/de130ab0-def7-11e9-b668-784f43822e80-profile_image-70x70.png"
private const val CATJAM_7TV = "https://cdn.7tv.app/emote/01F6ME9FRG0005TFYTWP1H8R42/2x.webp"
private const val GIF = "https://media.giphy.com/media/3o7abKhOpu0NwenH3O/giphy.gif"

private fun notice(id: String, name: String, kind: NoticeKind, sentence: String, sharedFrom: String? = null, viewers: Long? = null, tier: String? = null) =
    ChatLine(id, ChatLineKind.EVENT, "u$id", name, null, sentence, emptyList(), sharedFrom = sharedFrom, avatar = AVATAR, notice = ChatNotice(kind, sentence, tier = tier, viewers = viewers))

// Every message has a profile picture and 0 to 3 badges, like Twitch; every event switch has a line.
internal val PREVIEW_LINES = listOf(
    notice("f", "Bob", NoticeKind.FOLLOW, "Bob followed"),
    ChatLine(
        "m", ChatLineKind.MESSAGE, "um", "Alice", 0x1E90FF, "hi chat Kappa",
        listOf(ChatPart.Text("hi chat "), ChatPart.Emote("Kappa", twitchEmoteUrl("25"))),
        badges = listOf(MOD_BADGE, SUB_BADGE, VERIFIED_BADGE), avatar = AVATAR,
    ),
    ChatLine("7", ChatLineKind.MESSAGE, "u7", "Erin", 0xFF7F50, "this song catJam", listOf(ChatPart.Text("this song "), ChatPart.Emote("catJam", CATJAM_7TV)), badges = listOf(SUB_BADGE), avatar = AVATAR),
    ChatLine("g", ChatLineKind.MESSAGE, "ug", "Gus", 0x22AA55, "Happy dance", listOf(ChatPart.Gif("Happy dance", GIF)), badges = listOf(VIP_BADGE, PRIME_BADGE), avatar = AVATAR),
    notice("c", "Kim", NoticeKind.CHEER, "Kim cheered 100 bits"),
    ChatLine("r", ChatLineKind.MESSAGE, "ur", "Frank", 0x9ACD32, "same, love this city", replyTo = "@Alice: hi chat Kappa", avatar = AVATAR),
    ChatLine("1", ChatLineKind.MESSAGE, "u1", "Nina", 0xDAA520, "hello from the train!", avatar = AVATAR),
    // An announcement has no system message: it reads as the mod's own message (ChatNotices.notification).
    ChatLine(
        "a", ChatLineKind.MESSAGE, "um", "Alice", 0x1E90FF, "Stream ends at 8 pm", listOf(ChatPart.Text("Stream ends at 8 pm")),
        badges = listOf(MOD_BADGE, SUB_BADGE, VERIFIED_BADGE), avatar = AVATAR, notice = ChatNotice(NoticeKind.ANNOUNCEMENT, ""),
    ),
    ChatLine("@", ChatLineKind.MESSAGE, "u@", "Omar", 0x00CED1, "@you which city is this?", flags = setOf(ChatFlag.MENTIONS_BROADCASTER), badges = listOf(PRIME_BADGE), avatar = AVATAR),
    notice("s", "Dave", NoticeKind.SUB, "Dave subscribed at Tier 1.", tier = "Tier 1"),
    notice("t", "Lena", NoticeKind.SUB_GIFT, "Lena gifted a Tier 1 sub to Max!", tier = "Tier 1"),
    notice("x", "Quinn", NoticeKind.RAID, "Quinn is raiding with a party of 42.", viewers = 42),
    ChatLine("o", ChatLineKind.MESSAGE, "uo", "Rosa", 0xBA55D3, "hello from the other stream", sharedFrom = "OtherStreamer", avatar = AVATAR),
    ChatLine("!", ChatLineKind.MESSAGE, "u!", "Theo", 0xFF69B4, "!socials", avatar = AVATAR),
    ChatLine("n", ChatLineKind.MESSAGE, "un", "Nightbot", 0x7F7F7F, "Follow the socials: !socials", badges = listOf(VERIFIED_BADGE), avatar = AVATAR),
)
