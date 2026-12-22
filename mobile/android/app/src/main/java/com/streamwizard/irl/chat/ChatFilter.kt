package com.streamwizard.irl.chat

/*
 * Which chat lines show with the chat settings (SWIRL-433). Pure: applied when the lines are drawn,
 * the feed keeps them all.
 */

/** [lines] without the events switched off, bots and !commands (when hidden) and other channels' lines as [settings] says. */
fun visibleLines(lines: List<ChatLine>, settings: ChatSettings): List<ChatLine> {
    val bots = if (settings.hideBots) (ChatSettings.DEFAULT_BOTS + settings.extraBots).mapTo(HashSet()) { it.lowercase() } else emptySet()
    return lines.filter { settings.shows(it, bots) }
}

private fun ChatSettings.shows(line: ChatLine, bots: Set<String>): Boolean {
    if (line.name.lowercase() in bots) return false
    if (hideCommands && line.notice == null && line.text.startsWith('!')) return false
    if (line.sharedFrom != null && (otherChannels == OtherChannels.ONLY_MINE || (line.notice != null && !otherChannelEvents))) return false
    // By the notice, not the line kind: an announcement is a MESSAGE line with a notice.
    return when (line.notice?.kind) {
        NoticeKind.FOLLOW -> follows
        NoticeKind.SUB, NoticeKind.RESUB, NoticeKind.PRIME_PAID_UPGRADE, NoticeKind.GIFT_PAID_UPGRADE -> subs
        NoticeKind.SUB_GIFT, NoticeKind.COMMUNITY_SUB_GIFT, NoticeKind.PAY_IT_FORWARD -> gifts
        NoticeKind.RAID -> raids
        NoticeKind.CHEER -> cheers
        NoticeKind.ANNOUNCEMENT -> announcements
        // Watch streaks, charity, bits badges, modiversaries and other notices always show.
        else -> true
    }
}
