package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-433: which chat lines show with the chat settings. */
class ChatFilterTest {
    private fun message(id: String, name: String = "Alice", sharedFrom: String? = null) =
        ChatLine(id, ChatLineKind.MESSAGE, "u$id", name, null, "hello", sharedFrom = sharedFrom)

    private fun notice(kind: NoticeKind, id: String = kind.name, sharedFrom: String? = null, lineKind: ChatLineKind = ChatLineKind.EVENT) =
        ChatLine(id, lineKind, "u$id", "Bob", null, "x", emptyList(), sharedFrom = sharedFrom, notice = ChatNotice(kind, "x"))

    private fun ids(lines: List<ChatLine>, settings: ChatSettings) = visibleLines(lines, settings).map { it.id }

    @Test
    fun `defaults show every message and event`() {
        val lines = NoticeKind.entries.map { notice(it) } + message("m") + message("s", sharedFrom = "Other")
        assertEquals(lines.map { it.id }, ids(lines, ChatSettings()))
    }

    @Test
    fun `each event switch hides its own kinds and nothing else`() {
        val groups = mapOf<ChatSettings, Set<NoticeKind>>(
            ChatSettings(follows = false) to setOf(NoticeKind.FOLLOW),
            ChatSettings(subs = false) to setOf(NoticeKind.SUB, NoticeKind.RESUB, NoticeKind.PRIME_PAID_UPGRADE, NoticeKind.GIFT_PAID_UPGRADE),
            ChatSettings(gifts = false) to setOf(NoticeKind.SUB_GIFT, NoticeKind.COMMUNITY_SUB_GIFT, NoticeKind.PAY_IT_FORWARD),
            ChatSettings(raids = false) to setOf(NoticeKind.RAID),
            ChatSettings(cheers = false) to setOf(NoticeKind.CHEER),
            ChatSettings(announcements = false) to setOf(NoticeKind.ANNOUNCEMENT),
        )
        val lines = NoticeKind.entries.map { notice(it) } + message("m")
        for ((settings, hidden) in groups) {
            assertEquals(settings.toString(), lines.map { it.id } - hidden.map { it.name }.toSet(), ids(lines, settings))
        }
    }

    @Test
    fun `an announcement is hidden by its notice, also on a message line`() {
        val announcement = notice(NoticeKind.ANNOUNCEMENT, lineKind = ChatLineKind.MESSAGE)
        assertEquals(emptyList<String>(), ids(listOf(announcement), ChatSettings(announcements = false)))
    }

    @Test
    fun `watch streaks, charity, bits badges, modiversaries and other notices always show`() {
        val always = listOf(NoticeKind.WATCH_STREAK, NoticeKind.CHARITY_DONATION, NoticeKind.BITS_BADGE_TIER, NoticeKind.MODIVERSARY, NoticeKind.OTHER)
        val allOff = ChatSettings(
            follows = false, subs = false, gifts = false, raids = false, cheers = false, announcements = false,
        )
        val lines = always.map { notice(it) }
        assertEquals(lines.map { it.id }, ids(lines, allOff))
    }

    @Test
    fun `every event off leaves plain messages and mentions untouched`() {
        val allOff = ChatSettings(
            follows = false, subs = false, gifts = false, raids = false, cheers = false, announcements = false,
        )
        val mention = message("h").copy(flags = setOf(ChatFlag.MENTIONS_BROADCASTER))
        assertEquals(listOf("m", "h"), ids(listOf(message("m"), mention), allOff))
    }

    @Test
    fun `the default bots are hidden in any case, other names stay`() {
        val lines = listOf(message("1", "Nightbot"), message("2", "streamelements"), message("3", "STREAMLABS"), message("4", "Moobot"), message("5", "fossabot"), message("6", "NightbotFan"))
        assertEquals(listOf("6"), ids(lines, ChatSettings()))
    }

    @Test
    fun `added bot names are hidden in any case`() {
        val lines = listOf(message("1", "SoundAlerts"), message("2", "Alice"))
        assertEquals(listOf("2"), ids(lines, ChatSettings(extraBots = listOf("soundalerts"))))
    }

    @Test
    fun `hide bots off shows the default and added bots`() {
        val lines = listOf(message("1", "Nightbot"), message("2", "SoundAlerts"))
        assertEquals(listOf("1", "2"), ids(lines, ChatSettings(hideBots = false, extraBots = listOf("SoundAlerts"))))
    }

    @Test
    fun `hide commands hides messages that start with !, off shows them`() {
        val lines = listOf(message("1").copy(text = "!socials"), message("2").copy(text = "see !socials"), message("3"))
        assertEquals(listOf("2", "3"), ids(lines, ChatSettings()))
        assertEquals(listOf("1", "2", "3"), ids(lines, ChatSettings(hideCommands = false)))
    }

    @Test
    fun `hide commands leaves notices alone`() {
        val announcement = notice(NoticeKind.ANNOUNCEMENT, lineKind = ChatLineKind.MESSAGE).copy(text = "!drops are live")
        assertEquals(listOf(announcement.id), ids(listOf(announcement), ChatSettings()))
    }

    @Test
    fun `a bot's events are hidden too`() {
        assertEquals(emptyList<String>(), ids(listOf(notice(NoticeKind.FOLLOW).copy(name = "Nightbot")), ChatSettings()))
    }

    @Test
    fun `shared chat ALL shows other channels' messages and events`() {
        val lines = listOf(message("mine"), message("other", sharedFrom = "Carol"), notice(NoticeKind.SUB, "sub", sharedFrom = "Carol"))
        assertEquals(listOf("mine", "other", "sub"), ids(lines, ChatSettings(otherChannels = OtherChannels.ALL)))
    }

    @Test
    fun `shared chat ONLY_MINE hides every line of other channels`() {
        val lines = listOf(message("mine"), notice(NoticeKind.RAID, "raid"), message("other", sharedFrom = "Carol"), notice(NoticeKind.SUB, "sub", sharedFrom = "Carol"))
        assertEquals(listOf("mine", "raid"), ids(lines, ChatSettings(otherChannels = OtherChannels.ONLY_MINE)))
    }

    @Test
    fun `other channels' events off hides their notices, keeps their messages and my events`() {
        val lines = listOf(
            message("other", sharedFrom = "Carol"),
            notice(NoticeKind.SUB, "theirSub", sharedFrom = "Carol"),
            notice(NoticeKind.SUB, "mySub"),
            notice(NoticeKind.ANNOUNCEMENT, "theirAnnouncement", sharedFrom = "Carol", lineKind = ChatLineKind.MESSAGE),
        )
        assertEquals(listOf("other", "mySub"), ids(lines, ChatSettings(otherChannelEvents = false)))
    }
}
