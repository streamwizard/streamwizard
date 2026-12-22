package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-432: each `channel.chat.notification` notice type as a tagged line, with tier, months, viewers and colour. */
class ChatNoticesTest {

    /** A notification of [type] with its per-type object [detail]; [extra] adds payload fields. */
    private fun notice(type: String, detail: String = "null", system: String = "Carol did a thing.", said: String = "", extra: String = ""): ChatLine {
        val frame = """{"type":"channel.chat.notification","payload":{"broadcaster_user_id":"1337","broadcaster_user_name":"Streamer",
            "chatter_user_id":"9","chatter_user_name":"Carol","chatter_is_anonymous":false,"color":"#FF0000","badges":[],
            "system_message":"$system","message_id":"n-1","message":{"text":"$said","fragments":[]},"notice_type":"$type","$type":$detail$extra}}"""
        return (parseChatFrame(frame) as ChatUpdate.Add).line
    }

    private fun gifter(type: String) = notice(type, """{"gifter_is_anonymous":false,"gifter_user_id":"3","gifter_user_name":"Dave","gifter_user_login":"dave"}""")

    @Test
    fun `every notice type gets its kind, icon and label`() {
        val kinds = mapOf(
            notice("sub", """{"sub_plan":"1000","is_gift":false}""") to NoticeKind.SUB,
            notice("resub", """{"cumulative_months":5,"duration_months":1,"streak_months":null,"sub_plan":"2000","is_gift":false}""") to NoticeKind.RESUB,
            notice("sub_gift", """{"duration_months":1,"recipient_user_name":"Dave","sub_plan":"3000","community_gift_id":null}""") to NoticeKind.SUB_GIFT,
            notice("community_sub_gift", """{"id":"cg","total":5,"sub_plan":"1000","cumulative_total":null}""") to NoticeKind.COMMUNITY_SUB_GIFT,
            gifter("gift_paid_upgrade") to NoticeKind.GIFT_PAID_UPGRADE,
            notice("prime_paid_upgrade", """{"sub_plan":"1000"}""") to NoticeKind.PRIME_PAID_UPGRADE,
            gifter("pay_it_forward") to NoticeKind.PAY_IT_FORWARD,
            notice("raid", """{"user_id":"9","user_name":"Carol","user_login":"carol","viewer_count":42,"profile_image_url":""}""") to NoticeKind.RAID,
            notice("announcement", """{"color":"BLUE"}""") to NoticeKind.ANNOUNCEMENT,
            notice("bits_badge_tier", """{"tier":1000}""") to NoticeKind.BITS_BADGE_TIER,
            notice("charity_donation", """{"charity_name":"X","amount":{"value":500,"decimal_places":2,"currency":"USD"}}""") to NoticeKind.CHARITY_DONATION,
            notice("watch_streak", """{"consecutive_months":3}""") to NoticeKind.WATCH_STREAK,
            notice("modiversary", "{}") to NoticeKind.MODIVERSARY,
            notice("unraid") to NoticeKind.OTHER,
            notice("some_new_type") to NoticeKind.OTHER,
        )
        for ((line, kind) in kinds) {
            assertEquals(kind, line.notice?.kind)
            assertEquals("Carol did a thing.", line.notice?.sentence)
            assertEquals(ChatLineKind.EVENT, line.kind)
            assertEquals("${kind.icon} ${kind.label}", chatLineTag(line)?.substringBefore(" · "))
        }
        // Icon or label differs for every kind: no two kinds look the same without colour.
        assertEquals(NoticeKind.entries.size, NoticeKind.entries.map { it.icon + it.label }.toSet().size)
    }

    @Test
    fun `tier, months and viewers come from the notice object`() {
        val tiers = mapOf("1000" to "Tier 1", "2000" to "Tier 2", "3000" to "Tier 3", "Prime" to "Prime", "9000" to null)
        for ((plan, tier) in tiers) assertEquals(plan, tier, notice("sub", """{"sub_plan":"$plan","is_gift":false}""").notice?.tier)
        val resub = notice("resub", """{"cumulative_months":5,"duration_months":1,"streak_months":2,"sub_plan":"1000","is_gift":false}""")
        assertEquals(5L, resub.notice?.months)
        assertEquals("⭐ Resub · Tier 1 · 5 months", chatLineTag(resub))
        assertEquals(1L, notice("watch_streak", """{"consecutive_months":1}""").notice?.months)
        assertEquals("🔥 Watch streak · 1 month", chatLineTag(notice("watch_streak", """{"consecutive_months":1}""")))
    }

    @Test
    fun `a raid shows the raider's picture and the viewer count`() {
        val pic = "https://static-cdn.jtvnw.net/jtv_user_pictures/carol-profile_image-300x300.png"
        val raid = notice("raid", """{"user_id":"9","user_name":"Carol","user_login":"carol","viewer_count":42,"profile_image_url":"$pic"}""")
        assertEquals(42L, raid.notice?.viewers)
        assertEquals("https://static-cdn.jtvnw.net/jtv_user_pictures/carol-profile_image-70x70.png", raid.avatar)
        assertEquals("🚀 Raid · 42 viewers", chatLineTag(raid))
        val evil = notice("raid", """{"user_id":"9","user_name":"Carol","user_login":"carol","viewer_count":1,"profile_image_url":"http://evil.example/p.png"}""")
        assertNull(evil.avatar)
    }

    @Test
    fun `an announcement takes its colour, an unknown colour none`() {
        for (c in AnnouncementColor.entries) assertEquals(c, notice("announcement", """{"color":"${c.name}"}""", system = "", said = "hi").notice?.accent)
        assertNull(notice("announcement", """{"color":"PINK"}""", system = "", said = "hi").notice?.accent)
        assertEquals(AnnouncementColor.PURPLE, notice("announcement", """{"color":"purple"}""", system = "", said = "hi").notice?.accent)
        val a = notice("announcement", """{"color":"GREEN"}""", system = "", said = "Giveaway at 8!")
        assertEquals(ChatLineKind.MESSAGE, a.kind)
        assertEquals("", a.notice?.sentence)
        assertEquals(listOf(ChatPart.Text("Giveaway at 8!")), a.parts)
    }

    @Test
    fun `resub and announcement words have emotes and badges like a chat message`() {
        val badge = "https://static-cdn.jtvnw.net/badges/v1/abc/2"
        val frame = """{"type":"channel.chat.notification","payload":{"chatter_user_id":"9","chatter_user_name":"Carol","chatter_is_anonymous":false,
            "color":"","badges":[{"set_id":"subscriber","id":"6","info":"6","url_2x":"$badge"}],"system_message":"Carol subscribed.",
            "message_id":"n","message":{"text":"love it Kappa","fragments":[{"type":"text","text":"love it "},{"type":"emote","text":"Kappa","emote":{"id":"25"}}]},
            "notice_type":"resub","resub":{"cumulative_months":2,"sub_plan":"1000"}}}"""
        val l = (parseChatFrame(frame) as ChatUpdate.Add).line
        assertEquals(listOf(ChatPart.Text("love it "), ChatPart.Emote("Kappa", twitchEmoteUrl("25"))), l.parts)
        assertEquals(listOf(badge), l.badges)
        assertEquals("Carol subscribed. love it Kappa", l.text)
    }

    @Test
    fun `a shared chat notice is its plain kind, tagged with the source channel`() {
        val l = notice(
            "shared_chat_resub", """{"cumulative_months":3,"duration_months":1,"streak_months":null,"sub_plan":"1000","is_gift":false}""",
            extra = ""","source_broadcaster_user_id":"99","source_broadcaster_user_name":"OtherStreamer"""",
        )
        assertEquals(NoticeKind.RESUB, l.notice?.kind)
        assertEquals("OtherStreamer", l.sharedFrom)
        assertEquals("⭐ Resub · Tier 1 · 3 months · ⇄ OtherStreamer", chatLineTag(l))
        val raid = notice(
            "shared_chat_raid", """{"user_id":"9","user_name":"Carol","user_login":"carol","viewer_count":7,"profile_image_url":""}""",
            extra = ""","source_broadcaster_user_id":"99","source_broadcaster_user_name":"OtherStreamer"""",
        )
        assertEquals(NoticeKind.RAID, raid.notice?.kind)
        assertEquals(7L, raid.notice?.viewers)
    }

    @Test
    fun `an anonymous gifter shows no badges or picture`() {
        val frame = """{"type":"channel.chat.notification","payload":{"chatter_user_id":"9","chatter_user_name":"Carol","chatter_is_anonymous":true,
            "color":"","badges":[{"url_2x":"https://static-cdn.jtvnw.net/badges/v1/a/2"}],"user_profile_image_url":"https://static-cdn.jtvnw.net/p.png",
            "system_message":"An anonymous user gifted a sub.","message_id":"n","message":{"text":"","fragments":[]},"notice_type":"sub_gift",
            "sub_gift":{"sub_plan":"1000","community_gift_id":null}}}"""
        val l = (parseChatFrame(frame) as ChatUpdate.Add).line
        assertEquals("Anonymous", l.name)
        assertEquals(emptyList<String>(), l.badges)
        assertNull(l.avatar)
        assertEquals("🎁 Gift sub · Tier 1", chatLineTag(l))
    }
}
