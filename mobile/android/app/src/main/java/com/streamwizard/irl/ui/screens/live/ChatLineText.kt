package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.decode.BitmapFactoryDecoder
import coil3.request.ImageRequest
import com.streamwizard.irl.chat.AnnouncementColor
import com.streamwizard.irl.chat.ChatFlag
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatPart
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.chatLineTag
import com.streamwizard.irl.chat.isEmoteCdnUrl
import com.streamwizard.irl.chat.stillTwitchEmoteUrl
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * One chat line, in full (SWIRL-64, SWIRL-432): its tag ("🎁 Gift sub · Tier 1", "@ Mentions you"),
 * the reply it answers, a notice's sentence, then avatar, badges, name and the chatter's words with
 * emotes and GIFs as images; a notice without words is its tag, avatar and sentence. Notices and mentions get a bar on the left; the tag's icon and
 * words, not the bar's colour, say what the line is. TalkBack reads names and words, not the images.
 * [settings] (SWIRL-433): text size, which images load, which tags show, other channels dimmed.
 */
@Composable
internal fun ChatLineText(line: ChatLine, modifier: Modifier = Modifier, settings: ChatSettings = ChatSettings()) {
    val density = LocalDensity.current
    val style = remember(density, settings.textSize) {
        val offset = with(density) { 1.5.dp.toPx() }
        liveText(settings.textSize.sp, 500).copy(shadow = Shadow(Color.Black, Offset(offset, offset), blurRadius = offset * 2))
    }
    val colors = SwTheme.colors
    val name = remember(line.color, colors.onScrim) { readableNameColor(line.color, colors.onScrim) }
    val images = remember(line, settings) { lineImages(line, settings) }
    // Images of this line that failed (SWIRL-364): an emote shows its name, a badge or avatar nothing. Per line:
    // a new line tries again (the caches serve what loaded), and a failure recomposes only its own line.
    // Animated emotes on/off loads other images under the same keys: they get their own try.
    val failed = remember(line.id, settings.animatedEmotes) { mutableStateSetOf<String>() }
    val drawn = if (images.isEmpty()) emptySet() else images.keys - failed.toSet()
    val text = remember(line, settings, name, drawn, colors.mutedForeground) { lineText(line, settings, name, colors.mutedForeground, drawn) }
    val inline = remember(images, drawn) { images.filterKeys { it in drawn }.mapValues { (key, image) -> image.content(key, failed) } }
    val bar = barColor(line, settings, colors.accentText)
    // Only with the "⇄ name" tag: brightness alone must not tell the channels apart (colour-blind rule).
    val dim = if (settings.dimOtherChannels && settings.channelTag && line.sharedFrom != null) modifier.alpha(DIM_ALPHA) else modifier
    Text(
        text,
        if (bar == null) dim else dim.drawBehind { drawRect(bar, size = Size(BAR_WIDTH.toPx(), size.height)) }.padding(start = 9.dp),
        color = colors.onScrim,
        style = style,
        inlineContent = inline,
    )
}

/** [drawn]: keys of the images shown; any other emote or GIF is its name or alt text. */
internal fun lineText(line: ChatLine, settings: ChatSettings, name: Color, muted: Color, drawn: Set<String>): AnnotatedString = buildAnnotatedString {
    val small = SpanStyle(color = muted, fontSize = 0.8.em, fontWeight = FontWeight(700))
    chatLineTag(line, settings)?.let { tag ->
        withStyle(small) { append(tag) }
        // A notice's tag leads its sentence; a message's tag sits on its own line above it.
        append(if (line.notice != null) "  " else "\n")
    }
    line.replyTo?.let { reply ->
        // The cut never splits an emoji's surrogate pair.
        val cut = if (reply.length > REPLY_MAX && Character.isHighSurrogate(reply[REPLY_MAX - 1])) REPLY_MAX - 1 else REPLY_MAX
        withStyle(small.copy(fontWeight = FontWeight(500))) { append("↳ " + if (reply.length > REPLY_MAX) reply.take(cut) + "…" else reply) }
        append("\n")
    }
    // A notice without chatter words (raid, gift sub): its picture leads the sentence, which starts with the name.
    val wordless = line.notice != null && line.parts.isEmpty()
    val sentence = line.notice?.sentence.orEmpty()
    if (sentence.isNotEmpty()) {
        if (wordless && AVATAR in drawn) appendInlineContent(AVATAR, " ")
        withStyle(SpanStyle(fontWeight = FontWeight(700))) { append(sentence) }
        if (line.parts.isNotEmpty()) append("\n")
    }
    if (wordless) return@buildAnnotatedString
    if (AVATAR in drawn) appendInlineContent(AVATAR, " ")
    for (badge in line.badges) if (badge in drawn) appendInlineContent(badge, " ")
    withStyle(SpanStyle(color = name, fontWeight = FontWeight(700))) { append(line.name) }
    val action = ChatFlag.ACTION in line.flags
    append(if (action) " " else ": ")
    // `/me`: the words in italics, in the name colour.
    withStyle(if (action) SpanStyle(color = name, fontStyle = FontStyle.Italic) else SpanStyle()) {
        for (part in line.parts) when (part) {
            is ChatPart.Text -> append(part.text)
            is ChatPart.Emote -> part.key().let { if (it in drawn) appendInlineContent(it, part.name) else append(part.name) }
            is ChatPart.Gif -> part.key().let { if (it in drawn) appendInlineContent(it, part.alt) else append(part.alt) }
        }
    }
}

/** An inline image: [round] for the avatar; [still]: its first frame only. */
internal data class LineImage(val url: String, val size: TextUnit, val round: Boolean = false, val still: Boolean = false) {
    /** While loading the box stays empty; a failed image goes to [failed]. */
    fun content(key: String, failed: MutableSet<String>) = InlineTextContent(
        // shortcut: wide emotes and GIFs are fit inside a square, upgrade when the frame carries image sizes.
        Placeholder(size, size, PlaceholderVerticalAlign.TextCenter),
    ) {
        val shape = if (round) Modifier.clip(CircleShape) else Modifier
        val context = LocalPlatformContext.current
        // BitmapFactory decodes the first frame of an animated WebP or GIF; the extra keeps it apart in the memory cache.
        val model: Any = if (still) {
            remember(url) { ImageRequest.Builder(context).data(url).decoderFactory(BitmapFactoryDecoder.Factory()).memoryCacheKeyExtra("still", "1").build() }
        } else {
            url
        }
        AsyncImage(model, contentDescription = null, Modifier.fillMaxSize().then(shape), onError = { failed += key }, contentScale = ContentScale.Fit)
    }
}

/** Inline images of [line] by key, those [settings] shows; a badge's key is its URL. Left out, they are not loaded. */
internal fun lineImages(line: ChatLine, settings: ChatSettings): Map<String, LineImage> = buildMap {
    if (settings.avatars) line.avatar?.let { put(AVATAR, LineImage(it, AVATAR_SIZE, round = true)) }
    // A notice without chatter words shows only its picture (SWIRL-432).
    if (line.notice != null && line.parts.isEmpty()) return@buildMap
    if (settings.badges) for (badge in line.badges) put(badge, LineImage(badge, BADGE_SIZE))
    for (part in line.parts) when (part) {
        is ChatPart.Emote -> {
            val size = if (part.big) BIG_SIZE else EMOTE_SIZE
            val thirdParty = isEmoteCdnUrl(part.url)
            when {
                thirdParty && !settings.thirdPartyEmotes -> Unit
                settings.animatedEmotes -> put(part.key(), LineImage(part.url, size))
                // Twitch has a static image of each emote; 7TV/BTTV/FFZ only the animated one.
                else -> put(part.key(), LineImage(stillTwitchEmoteUrl(part.url), size, still = thirdParty))
            }
        }
        is ChatPart.Gif -> if (settings.gifs) put(part.key(), LineImage(part.url, BIG_SIZE))
        is ChatPart.Text -> Unit
    }
}

private fun ChatPart.Emote.key() = if (big) "big:$url" else url

private fun ChatPart.Gif.key() = "gif:$url"

/** The left bar: notices and mentions of the streamer; null for a plain message. */
private fun barColor(line: ChatLine, settings: ChatSettings, accent: Color): Color? = when {
    line.notice != null -> when (line.notice.accent) {
        AnnouncementColor.BLUE -> Color(0xFF3B82F6)
        AnnouncementColor.GREEN -> Color(0xFF22C55E)
        AnnouncementColor.ORANGE -> Color(0xFFF97316)
        AnnouncementColor.PURPLE -> Color(0xFFA855F7)
        AnnouncementColor.PRIMARY, null -> accent
    }
    ChatFlag.MENTIONS_BROADCASTER in line.flags && settings.mentions -> Color(0xFFF97316)
    else -> null
}

internal const val AVATAR = "avatar"
private const val REPLY_MAX = 80
private const val DIM_ALPHA = 0.55f
private val BAR_WIDTH = 3.dp
private val EMOTE_SIZE = 1.6.em
private val BIG_SIZE = 4.em
private val AVATAR_SIZE = 1.3.em
private val BADGE_SIZE = 1.2.em
