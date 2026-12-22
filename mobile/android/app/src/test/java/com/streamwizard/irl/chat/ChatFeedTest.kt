package com.streamwizard.irl.chat

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-64: the chat lines the panel shows. */
class ChatFeedTest {

    private fun msg(id: String, user: String = "u") = ChatLine(id, ChatLineKind.MESSAGE, user, user, null, "text $id")

    private fun ChatFeed.ids() = lines.value.map { it.id }

    @Test
    fun `lines are kept in arrival order, at most 200, the oldest dropped`() {
        val feed = ChatFeed()
        repeat(205) { feed.apply(ChatUpdate.Add(msg("m$it"))) }
        assertEquals(ChatFeed.MAX_LINES, feed.lines.value.size)
        assertEquals("m5", feed.ids().first())
        assertEquals("m204", feed.ids().last())
    }

    @Test
    fun `a line whose id is already there is skipped, as EventSub sends at least once`() {
        val feed = ChatFeed()
        listOf("a", "follow:u1:", "b", "follow:u1:", "a").forEach { feed.apply(ChatUpdate.Add(msg(it))) }
        assertEquals(listOf("a", "follow:u1:", "b"), feed.ids())
    }

    @Test
    fun `delete removes one message or the cheer line built from it, an unknown id nothing`() {
        val feed = ChatFeed()
        listOf("a", "b", "c").forEach { feed.apply(ChatUpdate.Add(msg(it))) }
        feed.apply(ChatUpdate.Add(ChatLine("cheer-msg", ChatLineKind.EVENT, "u", "u", null, "u cheered 100 bits: rude words")))
        feed.apply(ChatUpdate.Delete("b"))
        feed.apply(ChatUpdate.Delete("cheer-msg"))
        feed.apply(ChatUpdate.Delete("zzz"))
        assertEquals(listOf("a", "c"), feed.ids())
    }

    @Test
    fun `clear user removes every line of that user, also cheer and resub lines with their words`() {
        val feed = ChatFeed()
        feed.apply(ChatUpdate.Add(msg("1", user = "troll")))
        feed.apply(ChatUpdate.Add(msg("2", user = "nice")))
        feed.apply(ChatUpdate.Add(ChatLine("3", ChatLineKind.EVENT, "troll", "troll", null, "troll cheered 1 bit: rude words")))
        feed.apply(ChatUpdate.Add(ChatLine("4", ChatLineKind.EVENT, "troll", "troll", null, "troll subscribed. rude words")))
        feed.apply(ChatUpdate.Add(msg("5", user = "troll")))
        feed.apply(ChatUpdate.Add(ChatLine("6", ChatLineKind.EVENT, "nice", "nice", null, "nice followed")))
        feed.apply(ChatUpdate.ClearUser("troll"))
        assertEquals(listOf("2", "6"), feed.ids())
    }

    @Test
    fun `clear all and clear empty the lines, the connection state is separate`() {
        val feed = ChatFeed()
        feed.apply(ChatUpdate.Add(msg("1")))
        feed.setConnection(ChatConnection.CONNECTED)
        feed.apply(ChatUpdate.ClearAll)
        assertEquals(emptyList<String>(), feed.ids())
        feed.apply(ChatUpdate.Add(msg("2")))
        feed.clear()
        assertEquals(emptyList<String>(), feed.ids())
        assertEquals(ChatConnection.CONNECTED, feed.connection.value)
    }
}
