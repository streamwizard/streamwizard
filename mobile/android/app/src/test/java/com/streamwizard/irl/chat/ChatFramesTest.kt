package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-64: ws-server frames to chat lines, with payloads shaped like Twitch EventSub sends them. */
class ChatFramesTest {

    private fun frame(type: String, payload: String) = """{"type":"$type","payload":$payload}"""

    private fun added(type: String, payload: String) = (parseChatFrame(frame(type, payload)) as ChatUpdate.Add).line

    private val broadcaster = """"broadcaster_user_id":"1337","broadcaster_user_login":"streamer","broadcaster_user_name":"Streamer""""

    @Test
    fun `a chat message is a message line with the chatter's name, colour and text`() {
        val line = added(
            "channel.chat.message",
            """{$broadcaster,"chatter_user_id":"42","chatter_user_login":"alice","chatter_user_name":"Alice",
               "message_id":"m-1","message":{"text":"hello Kappa","fragments":[{"type":"text","text":"hello ","cheermote":null,"emote":null,"mention":null},
               {"type":"emote","text":"Kappa","cheermote":null,"emote":{"id":"25","emote_set_id":"0","owner_id":"0","format":["static"]},"mention":null}]},
               "color":"#1E90FF","badges":[{"set_id":"subscriber","id":"6","info":"6"}],"message_type":"text","cheer":null,"reply":null,
               "channel_points_custom_reward_id":null}""",
        )
        val kappa = ChatPart.Emote("Kappa", "https://static-cdn.jtvnw.net/emoticons/v2/25/static/dark/2.0")
        assertEquals(ChatLine("m-1", ChatLineKind.MESSAGE, "42", "Alice", 0x1E90FF, "hello Kappa", listOf(ChatPart.Text("hello "), kappa)), line)
    }

    @Test
    fun `no colour or a bad colour is null`() {
        for (color in listOf("", "blue", "#12345", "#GGGGGG", "#1234567")) {
            val line = added("channel.chat.message", """{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m","message":{"text":"x","fragments":[]},"color":"$color"}""")
            assertNull(color, line.color)
        }
        assertEquals(0xABCDEF, nameColor("#abcdef"))
    }

    @Test
    fun `a message with bits is the cheer line, without the cheermote words`() {
        val line = added(
            "channel.chat.message",
            """{$broadcaster,"chatter_user_id":"7","chatter_user_login":"bob","chatter_user_name":"Bob","message_id":"m-2",
               "message":{"text":"Cheer100 great stream","fragments":[{"type":"cheermote","text":"Cheer100","cheermote":{"prefix":"cheer","bits":100,"tier":100}},
               {"type":"text","text":" great stream"}]},"color":"","badges":[],"message_type":"text","cheer":{"bits":100}}""",
        )
        assertEquals("Bob cheered 100 bits: great stream", line.text)
        assertEquals(ChatNotice(NoticeKind.CHEER, line.text), line.notice)
        assertEquals(ChatLineKind.EVENT, line.kind)
        assertEquals("7", line.userId)
        val bare = added("channel.chat.message", """{"chatter_user_id":"7","chatter_user_name":"Bob","message_id":"m-3","message":{"text":"Cheer1","fragments":[{"type":"cheermote","text":"Cheer1"}]},"color":"","cheer":{"bits":1}}""")
        assertEquals("Bob cheered 1 bit", bare.text)
    }

    private fun notification(noticeType: String, system: String, text: String = "", anonymous: Boolean = false) =
        """{$broadcaster,"chatter_user_id":"9","chatter_user_login":"carol","chatter_user_name":"Carol","chatter_is_anonymous":$anonymous,
           "color":"#FF0000","badges":[],"system_message":"$system","message_id":"n-1","message":{"text":"$text","fragments":[]},
           "notice_type":"$noticeType","sub":null,"resub":null,"sub_gift":null,"community_sub_gift":null,"gift_paid_upgrade":null,
           "prime_paid_upgrade":null,"pay_it_forward":null,"raid":null,"unraid":null,"announcement":null,"bits_badge_tier":null,
           "charity_donation":null,"watch_streak":null}"""

    @Test
    fun `sub, resub, gift and raid notices are event lines in Twitch's words`() {
        val sub = added("channel.chat.notification", notification("sub", "Carol subscribed at Tier 1."))
        assertEquals(
            ChatLine(
                "n-1", ChatLineKind.EVENT, "9", "Carol", 0xFF0000, "Carol subscribed at Tier 1.", emptyList(),
                notice = ChatNotice(NoticeKind.SUB, "Carol subscribed at Tier 1."),
            ),
            sub,
        )
        val resub = added("channel.chat.notification", notification("resub", "Carol subscribed at Tier 1. They've subscribed for 5 months!", "love it"))
        assertEquals("Carol subscribed at Tier 1. They've subscribed for 5 months! love it", resub.text)
        val gift = added("channel.chat.notification", notification("community_sub_gift", "Carol is gifting 5 Tier 1 Subs to Streamer's community!"))
        assertEquals("Carol is gifting 5 Tier 1 Subs to Streamer's community!", gift.text)
        val raid = added("channel.chat.notification", notification("raid", "42 raiders from Carol have joined!"))
        assertEquals(ChatLineKind.EVENT, raid.kind)
        assertEquals("42 raiders from Carol have joined!", raid.text)
    }

    @Test
    fun `each sub_gift of a community gift is dropped, the community notice is the line`() {
        val part = notification("sub_gift", "Carol gifted a Tier 1 sub to Dave!")
            .replace(""""sub_gift":null""", """"sub_gift":{"duration_months":1,"cumulative_total":null,"recipient_user_id":"3","recipient_user_name":"Dave","recipient_user_login":"dave","sub_plan":"1000","community_gift_id":"cg-1"}""")
        assertNull(parseChatFrame(frame("channel.chat.notification", part)))
        val shared = notification("shared_chat_sub_gift", "Carol gifted a Tier 1 sub to Dave!").replace(
            "\"watch_streak\":null", "\"watch_streak\":null,\"shared_chat_sub_gift\":{\"community_gift_id\":\"cg-2\"}",
        )
        assertNull(parseChatFrame(frame("channel.chat.notification", shared)))
        val single = notification("sub_gift", "Carol gifted a Tier 1 sub to Dave!")
            .replace(""""sub_gift":null""", """"sub_gift":{"recipient_user_name":"Dave","community_gift_id":null}""")
        assertEquals("Carol gifted a Tier 1 sub to Dave!", added("channel.chat.notification", single).text)
    }

    @Test
    fun `an anonymous gift has no user and reads Anonymous`() {
        val line = added("channel.chat.notification", notification("sub_gift", "An anonymous user gifted a Tier 1 sub to Dave!", anonymous = true))
        assertEquals("Anonymous", line.name)
        assertNull(line.userId)
    }

    @Test
    fun `an announcement without a system message is the chatter's message, an empty notice nothing`() {
        val line = added("channel.chat.notification", notification("announcement", "", "Giveaway at 8!"))
        assertEquals(ChatLineKind.MESSAGE, line.kind)
        assertEquals("Giveaway at 8!", line.text)
        assertNull(parseChatFrame(frame("channel.chat.notification", notification("unknown", ""))))
    }

    @Test
    fun `a follow is an event line with a stable id`() {
        val payload = """{"user_id":"55","user_login":"erin","user_name":"Erin",$broadcaster,"followed_at":"2026-12-04T10:00:00.1Z"}"""
        assertEquals(
            ChatLine(
                "follow:55:2026-12-04T10:00:00.1Z", ChatLineKind.EVENT, "55", "Erin", null, "Erin followed", emptyList(),
                notice = ChatNotice(NoticeKind.FOLLOW, "Erin followed"),
            ),
            added("channel.follow", payload),
        )
    }

    @Test
    fun `delete, clear user and clear all`() {
        assertEquals(
            ChatUpdate.Delete("m-1"),
            parseChatFrame(frame("channel.chat.message_delete", """{$broadcaster,"target_user_id":"42","target_user_name":"Alice","target_user_login":"alice","message_id":"m-1"}""")),
        )
        assertEquals(
            ChatUpdate.ClearUser("42"),
            parseChatFrame(frame("channel.chat.clear_user_messages", """{$broadcaster,"target_user_id":"42","target_user_name":"Alice","target_user_login":"alice"}""")),
        )
        assertEquals(ChatUpdate.ClearAll, parseChatFrame(frame("channel.chat.clear", "{$broadcaster}")))
    }

    @Test
    fun `raw sub, gift, resub, raid and cheer events are not subscribed and print nothing`() {
        val dropped = mapOf(
            "channel.subscribe" to """{"user_id":"9","user_login":"carol","user_name":"Carol",$broadcaster,"tier":"1000","is_gift":false}""",
            "channel.subscription.gift" to """{"user_id":"9","user_login":"carol","user_name":"Carol",$broadcaster,"total":5,"tier":"1000","cumulative_total":null,"is_anonymous":false}""",
            "channel.subscription.message" to """{"user_id":"9","user_login":"carol","user_name":"Carol",$broadcaster,"tier":"1000","message":{"text":"hi","emotes":[]},"cumulative_months":5,"streak_months":null,"duration_months":1}""",
            "channel.raid" to """{"from_broadcaster_user_id":"9","from_broadcaster_user_login":"carol","from_broadcaster_user_name":"Carol","to_broadcaster_user_id":"1337","to_broadcaster_user_login":"streamer","to_broadcaster_user_name":"Streamer","viewers":42}""",
            "channel.cheer" to """{"is_anonymous":false,"user_id":"7","user_login":"bob","user_name":"Bob",$broadcaster,"message":"Cheer100","bits":100}""",
        )
        for ((type, payload) in dropped) assertNull(type, parseChatFrame(frame(type, payload)))
        assertEquals(
            listOf("channel.chat.message", "channel.chat.notification", "channel.chat.message_delete", "channel.chat.clear", "channel.chat.clear_user_messages", "channel.follow"),
            CHAT_CHANNELS,
        )
    }

    @Test
    fun `unknown types and malformed frames are ignored without a throw`() {
        val bad = listOf(
            "", "not json", "[]", "null", """{"type":"channel.chat.message"}""", """{"payload":{}}""",
            """{"type":"streamwizard.geo","payload":{"lat":1}}""",
            """{"type":"channel.chat.message","payload":"text"}""",
            // Missing or wrongly typed fields.
            frame("channel.chat.message", """{"chatter_user_name":"A","message_id":"m","message":{"fragments":[]}}"""),
            frame("channel.chat.message", """{"chatter_user_name":["A"],"message_id":"m","message":{"text":"x"}}"""),
            frame("channel.chat.message_delete", """{"message_id":null}"""),
            frame("channel.follow", """{"user_id":5,"user_name":"A"}"""),
            """{"type":"channel.chat.message","payload":{"message_id":"m"""",
        )
        for (f in bad) assertNull(f, parseChatFrame(f))
    }
}
