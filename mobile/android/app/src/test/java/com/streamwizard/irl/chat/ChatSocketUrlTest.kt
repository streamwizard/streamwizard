package com.streamwizard.irl.chat

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-64: the chat socket's URL and backoff (pure functions in ChatSocket.kt). */
class ChatSocketUrlTest {

    @Test
    fun `the url is origin slash ws with role and the exact channels, never a token`() {
        val url = chatSocketUrl("wss://ws.example.org", debug = false)!!
        assertEquals("wss://ws.example.org/ws?role=subscriber&channels=${CHAT_CHANNELS.joinToString(",")}", url)
        assertFalse(url, url.contains("token"))
        assertTrue(url.contains("channel.chat.message,") && url.contains("channel.follow"))
    }

    @Test
    fun `only scheme, host and port of the origin are used`() {
        assertEquals("wss://ws.example.org:8443/ws?role=subscriber&channels=a,b", chatSocketUrl(" WSS://ws.example.org:8443/ws/?token=x#y ", false, listOf("a", "b")))
        assertEquals("ws://localhost:8000/ws?role=subscriber&channels=a", chatSocketUrl("ws://localhost:8000", true, listOf("a")))
        assertEquals("wss://h.example/ws?role=subscriber&channels=a", chatSocketUrl("wss://user:secret@h.example", false, listOf("a")))
    }

    @Test
    fun `anything but wss is refused, debug builds also take ws localhost and nothing else`() {
        for (debug in listOf(false, true)) {
            for (bad in listOf("ws://ws.example.org", "ws://127.0.0.1:8000", "ws://10.0.2.2:8000", "https://ws.example.org", "http://localhost:8000", "wss://", "wss:///ws", "not a url", "")) {
                assertNull("$bad debug=$debug", chatSocketUrl(bad, debug))
            }
        }
        assertNull(chatSocketUrl("ws://localhost:8000", debug = false))
    }

    private val noJitter = object : Random() {
        override fun nextBits(bitCount: Int) = 0
    }

    @Test
    fun `backoff is 1 s doubling to 30 s`() {
        assertEquals(listOf(1_000L, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000), (0..7).map { chatBackoffMs(it, noJitter) })
        assertEquals(30_000L, chatBackoffMs(Int.MAX_VALUE, noJitter))
    }

    @Test
    fun `jitter takes off at most a quarter`() {
        val random = Random(7)
        repeat(1_000) {
            val attempt = it % 8
            val ceiling = minOf(30_000L, 1_000L shl minOf(attempt, 5))
            assertTrue(chatBackoffMs(attempt, random) in (ceiling * 3 / 4)..ceiling)
        }
    }
}
