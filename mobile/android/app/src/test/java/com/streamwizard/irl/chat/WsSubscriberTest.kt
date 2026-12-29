package com.streamwizard.irl.chat

import com.streamwizard.irl.phone.PHONE_CHANNEL
import com.streamwizard.irl.phone.PhoneCommand
import com.streamwizard.irl.switcher.SWITCHER_STATUS_CHANNEL
import com.streamwizard.irl.switcher.SwitcherStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-64: the chat's ws-server socket, only while the chat wants it. */
class WsSubscriberTest {
    /** Each socket made: its channels and its network (started while the socket runs). */
    private val made = mutableListOf<Pair<List<String>, FakeNetwork>>()

    private fun TestScope.subscriber() = WsSubscriber { channels, feed ->
        val network = FakeNetwork()
        made += channels to network
        ChatSocket("wss://ws.example.org/ws", FakeTokens("jwt"), network, { _, _ -> stays(SocketEvent.Opened, hello) }, backgroundScope, feed, log = {})
    }

    private val running get() = made.filter { it.second.started }.map { it.first }

    @Test
    fun `no socket until the chat asks, then only the chat channels`() = runTest {
        val s = subscriber()
        assertTrue(made.isEmpty())
        s.setChat(true)
        s.setChat(true)
        assertEquals(listOf(CHAT_CHANNELS), running)
        assertEquals(1, made.size)
        s.setChat(false)
        assertEquals(emptyList<List<String>>(), running)
    }

    @Test
    fun `switching the chat off clears the lines and closes the socket`() = runTest {
        val s = subscriber()
        val on = MutableStateFlow(true)
        backgroundScope.launch { s.clearWhenOff(on) }
        s.setChat(true)
        runCurrent()
        assertEquals(listOf("hi"), s.feed.lines.value.map { it.text })
        on.value = false
        runCurrent()
        assertTrue(s.feed.lines.value.isEmpty())
        assertTrue(running.isEmpty())
    }

    @Test
    fun `sign-out closes everything and clears the lines`() = runTest {
        val s = subscriber()
        s.setChat(true)
        runCurrent()
        s.stopAndClear()
        assertTrue(running.isEmpty())
        assertTrue(s.feed.lines.value.isEmpty())
        assertEquals(ChatConnection.OFF, s.feed.connection.value)
        assertFalse(made.isEmpty())
    }

    @Test
    fun `the switcher alone asks only its own channel, never a chat one`() = runTest {
        val s = subscriber()
        s.setSwitcher(true)
        assertEquals(listOf(listOf(SWITCHER_STATUS_CHANNEL)), running)
        s.setChat(true)
        assertEquals(listOf(CHAT_CHANNELS + SWITCHER_STATUS_CHANNEL), running)
        s.setChat(false)
        assertEquals(listOf(listOf(SWITCHER_STATUS_CHANNEL)), running)
        s.setSwitcher(false)
        assertTrue(running.isEmpty())
        s.setSwitcher(true)
        s.stopAndClear()
        assertTrue(running.isEmpty())
    }

    @Test
    fun `a switcher frame goes to its own flow, not the chat lines`() = runTest {
        val s = subscriber()
        val frames = mutableListOf<SwitcherStatus>()
        backgroundScope.launch { s.feed.switcher.collect { frames += it } }
        runCurrent()
        s.feed.apply(parseChatFrame("""{"type":"$SWITCHER_STATUS_CHANNEL","payload":{"state":"degraded","armed":true}}""")!!)
        runCurrent()
        // The same frame again (a heartbeat) still comes through: it says the status is fresh.
        s.feed.apply(parseChatFrame("""{"type":"$SWITCHER_STATUS_CHANNEL","payload":{"state":"degraded","armed":true}}""")!!)
        runCurrent()
        assertEquals(listOf(SwitcherStatus("degraded"), SwitcherStatus("degraded")), frames)
        assertTrue(s.feed.lines.value.isEmpty())
        // Not a status: dropped like any unknown frame.
        assertEquals(null, parseChatFrame("""{"type":"$SWITCHER_STATUS_CHANNEL","payload":{"armed":true}}"""))
    }

    @Test
    fun `what a workflow asks the phone has its own channel and flow`() = runTest {
        val s = subscriber()
        s.setPhone(true)
        assertEquals(listOf(listOf(PHONE_CHANNEL)), running)
        s.setChat(true)
        assertEquals(listOf(CHAT_CHANNELS + PHONE_CHANNEL), running)
        s.stopAndClear()
        assertTrue(running.isEmpty())

        val commands = mutableListOf<PhoneCommand>()
        backgroundScope.launch { s.feed.phone.collect { commands += it } }
        runCurrent()
        s.feed.apply(parseChatFrame("""{"type":"$PHONE_CHANNEL","payload":{"id":"a","command":"snapshot","countdown":3,"show":"viewers","sound":true,"buzz":true,"keep":true}}""")!!)
        runCurrent()
        assertEquals(listOf(PhoneCommand.Photo("a", 3, viewersSee = true, keep = true, sound = true, buzz = true)), commands)
        assertTrue(s.feed.lines.value.isEmpty())
        // A command from after this build, or without an id: left out.
        assertEquals(null, parseChatFrame("""{"type":"$PHONE_CHANNEL","payload":{"id":"b","command":"dance"}}"""))
        assertEquals(null, parseChatFrame("""{"type":"$PHONE_CHANNEL","payload":{"command":"snapshot"}}"""))
    }

    @Test
    fun `chat and switcher on in one frame start one socket`() = runTest {
        val queued = mutableListOf<() -> Unit>()
        val s = WsSubscriber({ queued += it }) { channels, feed ->
            val network = FakeNetwork()
            made += channels to network
            ChatSocket("wss://ws.example.org/ws", FakeTokens("jwt"), network, { _, _ -> stays(SocketEvent.Opened) }, backgroundScope, feed, log = {})
        }
        s.setChat(true)
        s.setSwitcher(true)
        assertEquals(1, queued.size)
        queued.removeAt(0)()
        assertEquals(listOf(CHAT_CHANNELS + SWITCHER_STATUS_CHANNEL), made.map { it.first })
        // Sign-out does not wait.
        s.stopAndClear()
        assertTrue(running.isEmpty())
    }

    @Test
    fun `chat off clears the lines only after the socket stopped`() = runTest {
        val queued = mutableListOf<() -> Unit>()
        val s = WsSubscriber({ queued += it }) { channels, feed ->
            val network = FakeNetwork()
            made += channels to network
            ChatSocket("wss://ws.example.org/ws", FakeTokens("jwt"), network, { _, _ -> stays(SocketEvent.Opened, hello) }, backgroundScope, feed, log = {})
        }
        val on = MutableStateFlow(true)
        backgroundScope.launch { s.clearWhenOff(on) }
        s.setChat(true)
        queued.removeAt(0)()
        runCurrent()
        assertEquals(listOf("hi"), s.feed.lines.value.map { it.text })
        on.value = false
        runCurrent()
        // First the stop, then the clear: a line the socket still delivered before its stop is gone too.
        queued.removeAt(0)()
        assertTrue(running.isEmpty())
        s.feed.apply(hello.update)
        queued.removeAt(0)()
        assertTrue(s.feed.lines.value.isEmpty())
    }
}

