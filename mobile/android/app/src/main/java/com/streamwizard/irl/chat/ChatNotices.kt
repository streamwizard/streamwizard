package com.streamwizard.irl.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/*
 * `channel.chat.notification` lines (SWIRL-64, SWIRL-432): subs, gifts, raids, announcements, ...
 * Twitch's `system_message` stays the sentence; the notice adds an icon, a label and the numbers.
 */

/**
 * What a non-message line is. [icon] and [label] tell the kinds apart, so colour is
 * never the only sign. The `shared_chat_*` notices are their plain kind with [ChatLine.sharedFrom] set.
 */
enum class NoticeKind(val icon: String, val label: String) {
    SUB("⭐", "Sub"),
    RESUB("⭐", "Resub"),
    SUB_GIFT("🎁", "Gift sub"),
    COMMUNITY_SUB_GIFT("🎁", "Community gift"),
    GIFT_PAID_UPGRADE("⬆", "Gift upgrade"),
    PRIME_PAID_UPGRADE("👑", "Prime upgrade"),
    PAY_IT_FORWARD("🔁", "Pay it forward"),
    RAID("🚀", "Raid"),
    ANNOUNCEMENT("📣", "Announcement"),
    BITS_BADGE_TIER("💎", "Bits badge"),
    CHARITY_DONATION("💗", "Charity"),
    WATCH_STREAK("🔥", "Watch streak"),
    MODIVERSARY("🛡", "Modiversary"),
    CHEER("💰", "Cheer"),
    FOLLOW("➕", "Follow"),
    OTHER("ℹ", "Notice"),
}

/** Twitch's announcement colours; PRIMARY is the channel's accent. */
enum class AnnouncementColor { PRIMARY, BLUE, GREEN, ORANGE, PURPLE }

/**
 * A notice line's details. [sentence] is Twitch's wording ("Carol subscribed at Tier 1."), may be
 * empty (an announcement); [tier] "Tier 1".."Tier 3" or "Prime"; [months] of a resub or watch
 * streak; [viewers] of a raid; [accent] of an announcement.
 */
data class ChatNotice(
    val kind: NoticeKind,
    val sentence: String,
    val tier: String? = null,
    val months: Long? = null,
    val viewers: Long? = null,
    val accent: AnnouncementColor? = null,
)

private val NOTICE_KINDS = NoticeKind.entries.associateBy { it.name.lowercase() }
private val TIERS = mapOf("1000" to "Tier 1", "2000" to "Tier 2", "3000" to "Tier 3", "Prime" to "Prime")

internal fun notification(p: JsonObject): ChatUpdate? {
    val id = p.str("message_id") ?: return null
    val anonymous = p.bool("chatter_is_anonymous") == true
    val name = if (anonymous) "Anonymous" else p.str("chatter_user_name") ?: return null
    val type = p.str("notice_type").orEmpty()
    val detail = p[type] as? JsonObject
    // Each gift of a community gift comes as its own sub_gift notice; the community_sub_gift notice already says it.
    if ((type == "sub_gift" || type == "shared_chat_sub_gift") && detail?.str("community_gift_id") != null) return null
    val system = p.str("system_message").orEmpty().trim()
    val body = p["message"] as? JsonObject
    val said = body?.str("text").orEmpty().trim()
    if (system.isEmpty() && said.isEmpty()) return null
    val notice = ChatNotice(
        NOTICE_KINDS[type.removePrefix("shared_chat_")] ?: NoticeKind.OTHER,
        system,
        tier = detail?.str("sub_plan")?.let(TIERS::get),
        months = detail?.long("cumulative_months") ?: detail?.long("consecutive_months"),
        viewers = detail?.long("viewer_count"),
        accent = detail?.str("color")?.let { c -> AnnouncementColor.entries.firstOrNull { it.name.equals(c, ignoreCase = true) } },
    )
    // An announcement has no system message: it reads as the chatter's message.
    val kind = if (system.isEmpty()) ChatLineKind.MESSAGE else ChatLineKind.EVENT
    val base = chatterLine(id, kind, p.str("chatter_user_id"), name, p).let {
        if (anonymous) it.copy(userId = null, badges = emptyList(), avatar = null) else it
    }
    val parts = if (said.isEmpty()) emptyList() else messageParts(said, body?.get("fragments") as? JsonArray, p["third_party_emotes"] as? JsonObject)
    return ChatUpdate.Add(
        base.copy(
            text = listOf(system, said).filter { it.isNotEmpty() }.joinToString(" "),
            parts = parts,
            // The raid notice carries the raider's picture even when the bot had none cached.
            avatar = twitchAvatarUrl(detail?.str("profile_image_url")) ?: base.avatar,
            notice = notice,
        ),
    )
}

/**
 * The small tag of a line, icon and words ("🎁 Gift sub · Tier 1", "@ Mentions you · ⇄ Carol"),
 * or null for a plain message. [settings] (SWIRL-433) can leave out the mention and
 * channel tags. A channel-points highlight shows as a plain message.
 */
fun chatLineTag(line: ChatLine, settings: ChatSettings = ChatSettings()): String? {
    val tags = mutableListOf<String>()
    line.notice?.let { n ->
        tags += "${n.kind.icon} ${n.kind.label}"
        n.tier?.let { tags += it }
        n.months?.let { tags += count(it, "month") }
        n.viewers?.let { tags += count(it, "viewer") }
    }
    if (ChatFlag.MENTIONS_BROADCASTER in line.flags && settings.mentions) tags += "@ Mentions you"
    if (settings.channelTag) line.sharedFrom?.let { tags += "⇄ $it" }
    return tags.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

private fun count(n: Long, word: String) = "$n ${if (n == 1L) word else word + "s"}"
