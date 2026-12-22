package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-364: Twitch and 7TV/BTTV/FFZ emotes of a chat message as image parts; untrusted data stays text. */
class ChatEmotesTest {

    private fun line(fragments: String, text: String, thirdParty: String? = null, cheer: String = "null"): ChatLine {
        val extra = thirdParty?.let { ""","third_party_emotes":$it""" }.orEmpty()
        val frame = """{"type":"channel.chat.message","payload":{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m",
            "message":{"text":"$text","fragments":$fragments},"color":"","cheer":$cheer$extra}}"""
        return (parseChatFrame(frame) as ChatUpdate.Add).line
    }

    private fun text(t: String) = """{"type":"text","text":"$t"}"""

    private fun tp(name: String, url: String) = """"$name":{"id":"x","name":"$name","provider":"7tv","url_1x":"$url","url_2x":"$url","url_4x":"$url"}"""

    private val kekwUrl = "https://cdn.7tv.app/emote/abc/2x.webp"
    private val kekw = ChatPart.Emote("KEKW", kekwUrl)

    @Test
    fun `a Twitch emote fragment is an emote with the CDN URL`() {
        val l = line("""[{"type":"emote","text":"Kappa","emote":{"id":"emotesv2_ab12"}},${text(" hi")}]""", "Kappa hi")
        assertEquals(listOf(ChatPart.Emote("Kappa", twitchEmoteUrl("emotesv2_ab12")), ChatPart.Text(" hi")), l.parts)
        assertEquals("Kappa hi", l.text)
    }

    @Test
    fun `a Twitch emote id that is not a plain id stays text`() {
        val l = line("""[{"type":"emote","text":"Kappa","emote":{"id":"../x?y"}},${text(" hi")}]""", "Kappa hi")
        assertEquals(listOf(ChatPart.Text("Kappa hi")), l.parts)
    }

    @Test
    fun `a third-party word is an emote and the spaces around it stay`() {
        val l = line("[${text("  so  KEKW  ok ")}]", "  so  KEKW  ok ", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(ChatPart.Text("  so  "), kekw, ChatPart.Text("  ok ")), l.parts)
    }

    @Test
    fun `a word with punctuation is not the emote`() {
        val l = line("[${text("KEKW! lol")}]", "KEKW! lol", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(ChatPart.Text("KEKW! lol")), l.parts)
    }

    @Test
    fun `a URL that is not https on a known emote CDN stays text`() {
        val bad = listOf(
            "http://cdn.7tv.app/x.webp", "javascript:alert(1)", "file:///etc/passwd", "https://a b", "https://evil.example/x.webp",
            "https://cdn.7tv.app.evil.example/x.webp", "https://user@cdn.7tv.app/x.webp", "https://cdn.7tv.app:8443/x.webp", "",
        )
        for (url in bad) {
            val l = line("[${text("KEKW")}]", "KEKW", "{${tp("KEKW", url)}}")
            assertEquals(url, listOf(ChatPart.Text("KEKW")), l.parts)
        }
    }

    @Test
    fun `the BTTV and FFZ CDNs are accepted`() {
        for (url in listOf("https://cdn.betterttv.net/emote/abc/2x.webp", "https://cdn.frankerfacez.com/emote/1/2")) {
            assertEquals(url, listOf(ChatPart.Emote("KEKW", url)), line("[${text("KEKW")}]", "KEKW", "{${tp("KEKW", url)}}").parts)
        }
    }

    @Test
    fun `a missing or malformed third-party field leaves the line plain`() {
        for (field in listOf(null, "null", "[]", "\"KEKW\"", "{\"KEKW\":5}", "{\"KEKW\":{\"url_2x\":7}}", "{\"KEKW\":{}}")) {
            val l = line("[${text("so KEKW")}]", "so KEKW", field)
            assertEquals(field, listOf(ChatPart.Text("so KEKW")), l.parts)
        }
    }

    @Test
    fun `Twitch and third-party emotes mix, mentions stay text`() {
        val frags = """[${text("hi ")},{"type":"mention","text":"@KEKW","mention":{}},${text(" KEKW ")},{"type":"emote","text":"Kappa","emote":{"id":"25"}}]"""
        val l = line(frags, "hi @KEKW KEKW Kappa", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(ChatPart.Text("hi @KEKW "), kekw, ChatPart.Text(" "), ChatPart.Emote("Kappa", twitchEmoteUrl("25"))), l.parts)
    }

    @Test
    fun `with no fragments the text is split for third-party emotes`() {
        assertEquals(listOf(ChatPart.Text("a "), kekw), line("[]", "a KEKW", "{${tp("KEKW", kekwUrl)}}").parts)
    }

    @Test
    fun `a cheer line stays plain text`() {
        val frags = """[{"type":"cheermote","text":"Cheer1"},${text(" KEKW ")},{"type":"emote","text":"Kappa","emote":{"id":"25"}}]"""
        val l = line(frags, "Cheer1 KEKW Kappa", "{${tp("KEKW", kekwUrl)}}", cheer = """{"bits":1}""")
        assertEquals(ChatLineKind.EVENT, l.kind)
        // The cheer's sentence is the line; it has no chatter parts.
        assertEquals(ChatNotice(NoticeKind.CHEER, l.text), l.notice)
        assertEquals(emptyList<ChatPart>(), l.parts)
    }

    @Test
    fun `a Twitch emote fragment with no text is text, not an emote without a name`() {
        val l = line("""[${text("hi")},{"type":"emote","text":"","emote":{"id":"25"}}]""", "hi")
        assertEquals(listOf(ChatPart.Text("hi")), l.parts)
    }

    @Test
    fun `fragments without text fall back to the message text`() {
        val l = line("""[{"type":"text"},{"type":"emote","emote":{"id":"25"}},5]""", "a KEKW", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(ChatPart.Text("a "), kekw), l.parts)
    }

    @Test
    fun `the same emote twice, and third-party emotes at the start and end of a fragment`() {
        val l = line("[${text("KEKW mid KEKW")}]", "KEKW mid KEKW", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(kekw, ChatPart.Text(" mid "), kekw), l.parts)
    }

    @Test
    fun `Unicode whitespace separates words`() {
        val l = line("[${text("a\u3000KEKW\u00A0b")}]", "a\u3000KEKW\u00A0b", "{${tp("KEKW", kekwUrl)}}")
        assertEquals(listOf(ChatPart.Text("a\u3000"), kekw, ChatPart.Text("\u00A0b")), l.parts)
    }

    @Test
    fun `an animated Twitch emote uses the animated URL, a static one the static URL`() {
        val l = line(
            """[{"type":"emote","text":"catJAM","emote":{"id":"emotesv2_1","format":["static","animated"]}},${text(" ")},
                {"type":"emote","text":"Kappa","emote":{"id":"25","format":["static"]}}]""",
            "catJAM Kappa",
        )
        assertEquals(
            listOf(
                ChatPart.Emote("catJAM", "https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_1/animated/dark/2.0"),
                ChatPart.Text(" "),
                ChatPart.Emote("Kappa", "https://static-cdn.jtvnw.net/emoticons/v2/25/static/dark/2.0"),
            ),
            l.parts,
        )
    }

    @Test
    fun `a GIF fragment is a GIF part with its URL unchanged`() {
        val url = "https://media.giphy.com/media/abc/giphy.gif?cid=x&rid=y"
        val l = line("""[${text("look ")},{"type":"gif","text":"dancing cat","gif":{"id":"abc","url":"$url"}}]""", "look dancing cat")
        assertEquals(listOf(ChatPart.Text("look "), ChatPart.Gif("dancing cat", url)), l.parts)
        // gif_id instead of id, and no alt text.
        val bare = line("""[{"type":"gif","text":"","gif":{"gif_id":"abc","url":"$url"}}]""", "")
        assertEquals(listOf(ChatPart.Gif("GIF", url)), bare.parts)
    }

    @Test
    fun `a GIF that is not https on giphy stays its text`() {
        val bad = listOf(
            "http://media.giphy.com/a.gif", "https://evil.example/a.gif", "https://giphy.com.evil.example/a.gif",
            "https://u@media.giphy.com/a.gif", "https://media.giphy.com:444/a.gif", "file:///sdcard/a.gif",
        )
        for (url in bad) {
            val l = line("""[{"type":"gif","text":"cat","gif":{"id":"a","url":"$url"}}]""", "cat")
            assertEquals(url, listOf(ChatPart.Text("cat")), l.parts)
        }
        assertEquals(listOf(ChatPart.Text("cat")), line("""[{"type":"gif","text":"cat","gif":null}]""", "cat").parts)
    }

    @Test
    fun `the still image of a Twitch emote is its static URL, other URLs stay as they are (SWIRL-433)`() {
        assertEquals(twitchEmoteUrl("emotesv2_ab12", animated = false), stillTwitchEmoteUrl(twitchEmoteUrl("emotesv2_ab12", animated = true)))
        assertEquals(twitchEmoteUrl("25"), stillTwitchEmoteUrl(twitchEmoteUrl("25")))
        val sevenTv = "https://cdn.7tv.app/emote/animated/dark/2x.webp"
        assertEquals(sevenTv, stillTwitchEmoteUrl(sevenTv))
    }
}
