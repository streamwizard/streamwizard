package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.chat.ChatNotice
import com.streamwizard.irl.chat.ChatPart
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.NoticeKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-432: a notice without chatter words (a raid) shows the raider's picture before its sentence. */
class ChatLineTextTest {

    private val sentence = "Mia is raiding with a party of 42."
    private val raid = ChatLine(
        "r", ChatLineKind.EVENT, "u1", "Mia", null, sentence, emptyList(),
        badges = listOf(BADGE), avatar = PICTURE, notice = ChatNotice(NoticeKind.RAID, sentence, viewers = 42),
    )

    private fun text(line: ChatLine, settings: ChatSettings) =
        lineText(line, settings, Color.White, Color.Gray, lineImages(line, settings).keys)

    private fun AnnotatedString.avatarAt() = getStringAnnotations(0, length).singleOrNull { it.item == AVATAR }?.start

    @Test
    fun `a raid loads the raider's picture, no badges, and draws it before the sentence`() {
        val settings = ChatSettings()
        assertEquals(setOf(AVATAR), lineImages(raid, settings).keys)
        assertEquals(PICTURE, lineImages(raid, settings).getValue(AVATAR).url)
        val text = text(raid, settings)
        assertTrue(text.text, text.text.startsWith("🚀 Raid · 42 viewers"))
        val at = text.avatarAt()!!
        assertEquals(text.text.indexOf(sentence) - 1, at)
        assertTrue(text.text.endsWith(sentence))
    }

    @Test
    fun `with profile pictures off the raid loads and draws no picture`() {
        val settings = ChatSettings(avatars = false)
        assertTrue(lineImages(raid, settings).isEmpty())
        val text = text(raid, settings)
        assertEquals(null, text.avatarAt())
        assertTrue(text.text.endsWith("  $sentence"))
    }

    @Test
    fun `a notice with words keeps its picture before the name, not before the sentence`() {
        val resub = raid.copy(parts = listOf(ChatPart.Text("hi")), notice = ChatNotice(NoticeKind.RESUB, "Kim resubscribed."))
        val text = text(resub, ChatSettings())
        val sentenceEnd = text.text.indexOf("Kim resubscribed.\n") + "Kim resubscribed.\n".length
        assertEquals(sentenceEnd, text.avatarAt())
        assertEquals(setOf(AVATAR, BADGE), lineImages(resub, ChatSettings()).keys)
    }

    private companion object {
        const val PICTURE = "https://static-cdn.jtvnw.net/user-default-pictures-uv/x-profile_image-70x70.png"
        const val BADGE = "https://static-cdn.jtvnw.net/badges/v1/x/2"
    }
}
