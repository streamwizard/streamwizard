package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-432: what a chat message shows besides its words: badges, avatar, reply, /me, highlights, shared chat. */
class ChatFramesMessageTest {

    private fun message(text: String, fragments: String = "[]", extra: String = ""): ChatLine {
        val frame = """{"type":"channel.chat.message","payload":{"broadcaster_user_id":"1337","broadcaster_user_name":"Streamer",
            "chatter_user_id":"42","chatter_user_name":"Alice","message_id":"m","message":{"text":"$text","fragments":$fragments},
            "color":"#1E90FF","message_type":"text"$extra}}"""
        return (parseChatFrame(frame) as ChatUpdate.Add).line
    }

    private fun text(t: String) = """{"type":"text","text":"$t"}"""
    private val badgeUrl = "https://static-cdn.jtvnw.net/badges/v1/abc/2"
    private val avatarUrl = "https://static-cdn.jtvnw.net/jtv_user_pictures/alice-profile_image-70x70.png"

    @Test
    fun `badges and the profile picture are Twitch CDN URLs, missing ones are left out`() {
        val l = message(
            "hi", "[${text("hi")}]",
            ""","badges":[{"set_id":"subscriber","id":"6","info":"6","url_2x":"$badgeUrl"},{"set_id":"vip","id":"1","info":""}],
               "user_profile_image_url":"$avatarUrl"""",
        )
        assertEquals(listOf(badgeUrl), l.badges)
        assertEquals(avatarUrl, l.avatar)
        val bare = message("hi", "[${text("hi")}]", ""","badges":[]""")
        assertEquals(emptyList<String>(), bare.badges)
        assertNull(bare.avatar)
    }

    @Test
    fun `badge and avatar URLs that are not https on static-cdn are dropped`() {
        val bad = listOf(
            "http://static-cdn.jtvnw.net/a.png", "https://evil.example/a.png", "https://static-cdn.jtvnw.net.evil.example/a.png",
            "https://user@static-cdn.jtvnw.net/a.png", "https://static-cdn.jtvnw.net:8443/a.png", "javascript:alert(1)", "not a url",
        )
        for (url in bad) {
            val l = message("hi", "[]", ""","badges":[{"set_id":"vip","id":"1","info":"","url_2x":"$url"}],"user_profile_image_url":"$url"""")
            assertEquals(url, emptyList<String>(), l.badges)
            assertNull(url, l.avatar)
        }
    }

    @Test
    fun `a reply shows the parent above and loses Twitch's @name prefix`() {
        val frags = """[{"type":"mention","text":"@Bob","mention":{"user_id":"7","user_name":"Bob","user_login":"bob"}},${text(" same here")}]"""
        val l = message(
            "@Bob same here", frags,
            ""","reply":{"parent_message_id":"p","parent_message_body":"where are you?","parent_user_id":"7","parent_user_name":"Bob",
               "parent_user_login":"bob","thread_message_id":"p","thread_user_id":"7","thread_user_name":"Bob","thread_user_login":"bob"}""",
        )
        assertEquals("@Bob: where are you?", l.replyTo)
        assertEquals("same here", l.text)
        assertEquals(listOf(ChatPart.Text("same here")), l.parts)
        assertNull(message("hi").replyTo)
    }

    @Test
    fun `a me message loses the ACTION markers and is marked`() {
        val l = message(
            "\\u0001ACTION waves Kappa\\u0001",
            """[${text("\\u0001ACTION waves ")},{"type":"emote","text":"Kappa","emote":{"id":"25"}},${text("\\u0001")}]""",
        )
        assertTrue(ChatFlag.ACTION in l.flags)
        assertEquals("waves Kappa", l.text)
        assertEquals(listOf(ChatPart.Text("waves "), ChatPart.Emote("Kappa", twitchEmoteUrl("25"))), l.parts)
        // Only the text form without fragments.
        assertEquals(listOf(ChatPart.Text("dances")), message("\\u0001ACTION dances\\u0001").parts)
        assertTrue(ChatFlag.ACTION !in message("ACTION no markers").flags)
    }

    @Test
    fun `a channel points highlighted message reads as a plain message`() {
        val frame = """{"type":"channel.chat.message","payload":{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m",
            "message":{"text":"look","fragments":[]},"color":"","message_type":"channel_points_highlighted"}}"""
        val line = (parseChatFrame(frame) as ChatUpdate.Add).line
        assertTrue(line.flags.isEmpty())
        assertNull(chatLineTag(line))
    }

    @Test
    fun `a gigantified emote message shows its last emote big`() {
        val frame = """{"type":"channel.chat.message","payload":{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m",
            "message":{"text":"Kappa hi LUL","fragments":[{"type":"emote","text":"Kappa","emote":{"id":"25"}},${text(" hi ")},
            {"type":"emote","text":"LUL","emote":{"id":"425618"}}]},"color":"","message_type":"power_ups_gigantified_emote"}}"""
        val parts = (parseChatFrame(frame) as ChatUpdate.Add).line.parts
        assertEquals(
            listOf(ChatPart.Emote("Kappa", twitchEmoteUrl("25")), ChatPart.Text(" hi "), ChatPart.Emote("LUL", twitchEmoteUrl("425618"), big = true)),
            parts,
        )
    }

    @Test
    fun `a mention of the streamer is flagged, of someone else not`() {
        fun mention(id: String) = """[{"type":"mention","text":"@X","mention":{"user_id":"$id","user_name":"X","user_login":"x"}},${text(" hi")}]"""
        assertTrue(ChatFlag.MENTIONS_BROADCASTER in message("@X hi", mention("1337")).flags)
        assertTrue(ChatFlag.MENTIONS_BROADCASTER !in message("@X hi", mention("7")).flags)
    }

    @Test
    fun `a shared chat message from another channel carries its name, from this channel not`() {
        val other = message("hi", extra = ""","source_broadcaster_user_id":"99","source_broadcaster_user_name":"OtherStreamer"""")
        assertEquals("OtherStreamer", other.sharedFrom)
        assertEquals("⇄ OtherStreamer", chatLineTag(other))
        val own = message("hi", extra = ""","source_broadcaster_user_id":"1337","source_broadcaster_user_name":"Streamer"""")
        assertNull(own.sharedFrom)
        assertNull(message("hi", extra = ""","source_broadcaster_user_id":null""").sharedFrom)
    }

    @Test
    fun `a 300x300 profile picture becomes Twitch's 70x70`() {
        val big = "https://static-cdn.jtvnw.net/jtv_user_pictures/alice-profile_image-300x300.png"
        assertEquals(avatarUrl, message("hi", extra = ""","user_profile_image_url":"$big"""").avatar)
    }

    private fun reply(parentName: String, parentLogin: String) =
        ""","reply":{"parent_message_id":"p","parent_message_body":"yo","parent_user_id":"1337","parent_user_name":"$parentName",
           "parent_user_login":"$parentLogin","thread_message_id":"p","thread_user_id":"1337","thread_user_name":"$parentName","thread_user_login":"$parentLogin"}"""

    @Test
    fun `the reply prefix goes by display name or login, in any case`() {
        // A display name that is not the login (e.g. a CJK name): Twitch writes the login.
        assertEquals("same here", message("@bob_login same here", extra = reply("ボブ", "bob_login")).text)
        assertEquals("same here", message("@BOB same here", extra = reply("Bob", "bob")).text)
        assertEquals("@Carol same here", message("@Carol same here", extra = reply("Bob", "bob")).text)
    }

    @Test
    fun `Twitch's @mention in front of a reply to the streamer is not a mention, one in the words is`() {
        fun frags(rest: String) = """[{"type":"mention","text":"@Streamer","mention":{"user_id":"1337","user_name":"Streamer","user_login":"streamer"}},$rest]"""
        val plain = message("@Streamer hi", frags(text(" hi")), reply("Streamer", "streamer"))
        assertEquals("hi", plain.text)
        assertTrue(ChatFlag.MENTIONS_BROADCASTER !in plain.flags)
        val again = message(
            "@Streamer hi @Streamer",
            frags("""${text(" hi ")},{"type":"mention","text":"@Streamer","mention":{"user_id":"1337","user_name":"Streamer","user_login":"streamer"}}"""),
            reply("Streamer", "streamer"),
        )
        assertTrue(ChatFlag.MENTIONS_BROADCASTER in again.flags)
    }

    @Test
    fun `gigantified takes the last Twitch emote, not a 7TV one after it`() {
        val frame = """{"type":"channel.chat.message","payload":{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m",
            "message":{"text":"Kappa KEKW","fragments":[{"type":"emote","text":"Kappa","emote":{"id":"25"}},${text(" KEKW")}]},
            "third_party_emotes":{"KEKW":{"id":"x","name":"KEKW","provider":"7tv","url_1x":"https://cdn.7tv.app/e/1x.webp",
            "url_2x":"https://cdn.7tv.app/e/2x.webp","url_4x":"https://cdn.7tv.app/e/4x.webp"}},
            "color":"","message_type":"power_ups_gigantified_emote"}}"""
        val parts = (parseChatFrame(frame) as ChatUpdate.Add).line.parts
        assertEquals(
            listOf(ChatPart.Emote("Kappa", twitchEmoteUrl("25"), big = true), ChatPart.Text(" "), ChatPart.Emote("KEKW", "https://cdn.7tv.app/e/2x.webp")),
            parts,
        )
    }

    @Test
    fun `the tag lists mention and shared chat in words`() {
        val l = ChatLine(
            "m", ChatLineKind.MESSAGE, "1", "A", null, "x",
            flags = setOf(ChatFlag.MENTIONS_BROADCASTER, ChatFlag.ACTION), sharedFrom = "B",
        )
        assertEquals("@ Mentions you · ⇄ B", chatLineTag(l))
        assertNull(chatLineTag(ChatLine("m", ChatLineKind.MESSAGE, "1", "A", null, "x")))
    }

    @Test
    fun `chat settings leave out the mention and channel tags (SWIRL-433)`() {
        val l = ChatLine(
            "m", ChatLineKind.MESSAGE, "1", "A", null, "x",
            flags = setOf(ChatFlag.MENTIONS_BROADCASTER), sharedFrom = "B",
        )
        val off = ChatSettings(mentions = false, channelTag = false)
        assertNull(chatLineTag(l, off))
        // A notice keeps its own tag.
        val sub = l.copy(flags = emptySet(), notice = ChatNotice(NoticeKind.SUB, "A subscribed.", tier = "Tier 1"))
        assertEquals("⭐ Sub · Tier 1", chatLineTag(sub, off))
    }
}
