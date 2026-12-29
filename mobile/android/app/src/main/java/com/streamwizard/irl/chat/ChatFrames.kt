package com.streamwizard.irl.chat

import com.streamwizard.irl.phone.PHONE_CHANNEL
import com.streamwizard.irl.phone.PhoneCommand
import com.streamwizard.irl.phone.parsePhoneCommand
import com.streamwizard.irl.switcher.SWITCHER_STATUS_CHANNEL
import com.streamwizard.irl.switcher.SwitcherStatus
import com.streamwizard.irl.switcher.parseSwitcherStatus
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

/*
 * ws-server subscriber frames for the built-in chat (SWIRL-64): `{type, payload}` with Twitch
 * EventSub payloads (`@repo/schemas/eventsub/chat` and `channel` in the streamwizard repo).
 * Chat text is the viewers' words: nothing here logs a frame or puts one in an exception.
 */

enum class ChatLineKind { MESSAGE, EVENT }

/**
 * One line of the chat panel. [userId] is the chatter (for "clear this user's messages"); [color]
 * is Twitch's name colour as 0xRRGGBB, null when the chatter has none or it is not a valid hex.
 * [text] is the whole line as words ("Alice followed"). [parts] is what the chatter wrote, with its
 * emotes as images (SWIRL-364); empty on a [notice] line where the chatter wrote nothing.
 * SWIRL-432: [badges] and [avatar] are Twitch CDN image URLs (empty/null when the bot had none
 * cached); [replyTo] is the answered message as "@name: text"; [sharedFrom] is the other channel
 * of a shared chat; [notice] is set on every line that is not a viewer's chat message.
 */
data class ChatLine(
    val id: String,
    val kind: ChatLineKind,
    val userId: String?,
    val name: String,
    val color: Int?,
    val text: String,
    val parts: List<ChatPart> = listOf(ChatPart.Text(text)),
    val badges: List<String> = emptyList(),
    val avatar: String? = null,
    val replyTo: String? = null,
    val flags: Set<ChatFlag> = emptySet(),
    val sharedFrom: String? = null,
    val notice: ChatNotice? = null,
)

/**
 * Marks on a chat message. ACTION: `/me`, shown in italics in the name colour. MENTIONS_BROADCASTER:
 * the message @-mentions the streamer.
 */
enum class ChatFlag { ACTION, MENTIONS_BROADCASTER }

/** A piece of a chat line: words, or an image (always https, on an allowed host). */
sealed interface ChatPart {
    data class Text(val text: String) : ChatPart
    /** [big]: a gigantified emote (power-up). */
    data class Emote(val name: String, val url: String, val big: Boolean = false) : ChatPart
    /** A Twitch chat GIF; [alt] is its alt text. */
    data class Gif(val alt: String, val url: String) : ChatPart
}

/** What one frame does to the chat. */
sealed interface ChatUpdate {
    data class Add(val line: ChatLine) : ChatUpdate
    data class Delete(val messageId: String) : ChatUpdate
    data class ClearUser(val userId: String) : ChatUpdate
    data object ClearAll : ChatUpdate

    /** The auto switcher's status (SWIRL-491): never a chat line, the feed passes it on. */
    data class Switcher(val status: SwitcherStatus) : ChatUpdate

    /** What a workflow asks the phone: never a chat line either. */
    data class Phone(val command: PhoneCommand) : ChatUpdate
}

/**
 * The `channels` filter sent to ws-server (exact names, no wildcard). Not `channel.subscribe`,
 * `.subscription.*`, `.raid` or `.cheer`: as in the deck (`use-deck-chat-room.ts`) their lines come
 * from `channel.chat.notification` (Twitch's wording) and the chat message that carried the bits.
 */
val CHAT_CHANNELS = listOf(
    "channel.chat.message",
    "channel.chat.notification",
    "channel.chat.message_delete",
    "channel.chat.clear",
    "channel.chat.clear_user_messages",
    "channel.follow",
)

private val json = Json { ignoreUnknownKeys = true }
private val HEX_COLOR = Regex("#[0-9A-Fa-f]{6}")
private const val ACTION_START = "\u0001ACTION "
private const val ACTION_END = "\u0001"

/** The update in one frame, or null for an unknown type, a dropped duplicate or a malformed frame. */
fun parseChatFrame(frame: String): ChatUpdate? = try {
    val root = json.parseToJsonElement(frame) as? JsonObject
    val payload = root?.get("payload") as? JsonObject
    if (payload == null) null else update(root.str("type"), payload)
} catch (_: Exception) {
    // Malformed JSON or a field of the wrong type; the message would carry chat text, so it goes nowhere.
    null
} catch (_: LinkageError) {
    // A parser helper that fails to load (SWIRL-364: a regex Android rejects) drops the frame; on the
    // OkHttp thread it would otherwise crash the app, live stream included.
    null
}

private fun update(type: String?, p: JsonObject): ChatUpdate? = when (type) {
    "channel.chat.message" -> message(p)
    "channel.chat.notification" -> notification(p)
    "channel.chat.message_delete" -> p.str("message_id")?.let { ChatUpdate.Delete(it) }
    "channel.chat.clear_user_messages" -> p.str("target_user_id")?.let { ChatUpdate.ClearUser(it) }
    "channel.chat.clear" -> ChatUpdate.ClearAll
    "channel.follow" -> follow(p)
    SWITCHER_STATUS_CHANNEL -> parseSwitcherStatus(p)?.let { ChatUpdate.Switcher(it) }
    PHONE_CHANNEL -> parsePhoneCommand(p)?.let { ChatUpdate.Phone(it) }
    else -> null
}

private fun message(p: JsonObject): ChatUpdate? {
    val id = p.str("message_id") ?: return null
    val name = p.str("chatter_user_name") ?: return null
    val body = p["message"] as? JsonObject ?: return null
    val base = chatterLine(id, ChatLineKind.MESSAGE, p.str("chatter_user_id"), name, p)
    val bits = (p["cheer"] as? JsonObject)?.long("bits")
    if (bits != null) {
        // "Cheer100 great stream": the cheermote words go, the amount is in the sentence.
        val words = (body["fragments"] as? JsonArray)?.mapNotNull { f ->
            (f as? JsonObject)?.takeIf { it.str("type") != "cheermote" }?.str("text")
        }?.joinToString("")?.trim().orEmpty()
        val text = "$name cheered $bits ${if (bits == 1L) "bit" else "bits"}" + if (words.isEmpty()) "" else ": $words"
        return ChatUpdate.Add(base.copy(kind = ChatLineKind.EVENT, text = text, parts = emptyList(), notice = ChatNotice(NoticeKind.CHEER, text)))
    }
    var text = body.str("text") ?: return null
    var fragments = body["fragments"] as? JsonArray
    val flags = mutableSetOf<ChatFlag>()
    val reply = p["reply"] as? JsonObject
    val parent = reply?.str("parent_user_name")
    // Twitch starts a reply with "@parent " (display name or login); the reply line above the message says it.
    val prefix = listOfNotNull(parent, reply?.str("parent_user_login")).firstOrNull { text.startsWith("@$it ", ignoreCase = true) }
    if (prefix != null) {
        val cut = prefix.length + 2
        text = text.substring(cut)
        fragments = fragments?.trimText(cut, 0)
    }
    if (text.length > ACTION_START.length && text.startsWith(ACTION_START) && text.endsWith(ACTION_END)) {
        text = text.substring(ACTION_START.length, text.length - ACTION_END.length)
        fragments = fragments?.trimText(ACTION_START.length, ACTION_END.length)
        flags += ChatFlag.ACTION
    }
    val broadcaster = p.str("broadcaster_user_id")
    // On the trimmed fragments: the @mention Twitch puts in front of a reply to the streamer is not a mention.
    val mentions = fragments?.any { f ->
        f is JsonObject && f.str("type") == "mention" && broadcaster != null && (f["mention"] as? JsonObject)?.str("user_id") == broadcaster
    } == true
    if (mentions) flags += ChatFlag.MENTIONS_BROADCASTER
    val type = p.str("message_type")
    var parts = messageParts(text, fragments, p["third_party_emotes"] as? JsonObject)
    if (type == "power_ups_gigantified_emote") {
        // Only Twitch's own emotes can be gigantified, not 7TV/BTTV/FFZ words.
        val last = parts.indexOfLast { it is ChatPart.Emote && twitchImageUrl(it.url) != null }
        if (last >= 0) parts = parts.toMutableList().also { it[last] = (it[last] as ChatPart.Emote).copy(big = true) }
    }
    val replyTo = parent?.let { "@$it: ${reply.str("parent_message_body").orEmpty()}" }
    return ChatUpdate.Add(base.copy(text = text, parts = parts, replyTo = replyTo, flags = flags))
}

private fun follow(p: JsonObject): ChatUpdate? {
    val userId = p.str("user_id") ?: return null
    val name = p.str("user_name") ?: return null
    val text = "$name followed"
    // EventSub has no id for a follow; one user follows once per followed_at.
    val id = "follow:$userId:${p.str("followed_at").orEmpty()}"
    return ChatUpdate.Add(ChatLine(id, ChatLineKind.EVENT, userId, name, null, text, emptyList(), notice = ChatNotice(NoticeKind.FOLLOW, text)))
}

/** A line with the chatter's colour, badges, avatar and shared-chat source from [p]. */
internal fun chatterLine(id: String, kind: ChatLineKind, userId: String?, name: String, p: JsonObject) = ChatLine(
    id, kind, userId, name, nameColor(p.str("color")), "",
    badges = (p["badges"] as? JsonArray)?.mapNotNull { twitchImageUrl((it as? JsonObject)?.str("url_2x")) }.orEmpty(),
    avatar = twitchAvatarUrl(p.str("user_profile_image_url")),
    sharedFrom = p.str("source_broadcaster_user_id")?.takeIf { it != p.str("broadcaster_user_id") }?.let { p.str("source_broadcaster_user_name") },
)

/** Twitch's `#RRGGBB`, as 0xRRGGBB; null for "" (no colour chosen) or anything else. */
internal fun nameColor(hex: String?): Int? = hex?.takeIf { HEX_COLOR.matches(it) }?.substring(1)?.toInt(16)

private fun JsonObject.prim(key: String): JsonPrimitive? = (get(key) as? JsonPrimitive)?.takeUnless { it is JsonNull }

internal fun JsonObject.str(key: String): String? = prim(key)?.takeIf { it.isString }?.content

internal fun JsonObject.long(key: String): Long? = prim(key)?.longOrNull

internal fun JsonObject.bool(key: String): Boolean? = prim(key)?.booleanOrNull
