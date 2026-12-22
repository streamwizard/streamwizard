package com.streamwizard.irl.chat

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-64: the chat socket's backoff and network rules. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatSocketNetworkTest {

    @Test
    fun `failures back off 1, 2, 4 s, only a socket open for 10 s resets it`() = runTest {
        val shortOpen = flowOf(SocketEvent.Opened, SocketEvent.Ended(closeCode = 1006))
        val longOpen = flow {
            emit(SocketEvent.Opened)
            delay(ChatSocket.STABLE_MS + 1)
            emit(SocketEvent.Ended(closeCode = 1006))
        }
        val rig = Rig(this, FakeTokens("jwt"), dropped, dropped, shortOpen, longOpen, dropped)
        rig.socket.start()
        settle()
        // 0 → 1 s → 3 s (open, closed at once: no reset) → 4 s wait → 7 s (open 10 s: reset) → 1 s → 18 s → 2 s → 20 s.
        assertEquals(listOf(0L, 1_000, 3_000, 7_000, 18_001, 20_001), rig.times)
    }

    @Test
    fun `a network lost during the wait shows offline after a second, its return connects at once`() = runTest {
        val rig = Rig(this, FakeTokens("jwt"), dropped)
        rig.socket.start()
        settle(300)
        rig.network.change(usable = false)
        settle(900)
        assertEquals(ChatConnection.CONNECTING, rig.state) // not yet: no flash for a short gap
        settle(200)
        assertEquals(ChatConnection.OFFLINE, rig.state)
        settle(3_600)
        rig.network.change(usable = true)
        runCurrent()
        assertEquals(listOf(0L, 5_000L), rig.times)
    }

    @Test
    fun `a network that dies during the token call shows offline after the grace, not connecting for a backoff`() = runTest {
        val tokens = FakeTokens(null)
        val rig = Rig(this, tokens)
        tokens.onAccess = {
            rig.network.change(usable = false)
            tokens.onAccess = {}
        }
        rig.socket.start()
        settle(1_100)
        assertEquals(ChatConnection.OFFLINE, rig.state)
    }

    @Test
    fun `no offline flash while the monitor reports its first networks`() = runTest {
        val rig = Rig(this, FakeTokens("jwt"), stays(SocketEvent.Opened), network = FakeNetwork(usable = false))
        rig.socket.start()
        settle(200)
        assertEquals(ChatConnection.CONNECTING, rig.state)
        rig.network.change(usable = true)
        runCurrent()
        assertEquals(listOf(200L), rig.times)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `a network switch keeps a healthy socket, losing every network drops it`() = runTest {
        var cancelled = false
        val rig = Rig(this, FakeTokens("jwt"), stays(SocketEvent.Opened) { cancelled = true }, stays(SocketEvent.Opened))
        rig.socket.start()
        settle(5_000)
        rig.network.change(usable = true) // e.g. cellular joined: Wi-Fi still carries the socket
        settle(5_000)
        assertFalse(cancelled)
        assertEquals(1, rig.connects.size)
        rig.network.change(usable = false)
        settle(2_000)
        assertTrue(cancelled)
        assertEquals(ChatConnection.OFFLINE, rig.state)
        rig.network.change(usable = true)
        runCurrent()
        assertEquals(listOf(0L, 12_000L), rig.times)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `losing the network before the socket opens cancels the pending connect`() = runTest {
        var cancelled = false
        val rig = Rig(this, FakeTokens("jwt"), pending { cancelled = true })
        rig.socket.start()
        settle(300)
        rig.network.change(usable = false)
        runCurrent()
        assertTrue(cancelled)
    }

    @Test
    fun `a flapping network before any open still grows the backoff, each return retries at once`() = runTest {
        val rig = Rig(this, FakeTokens("jwt"), pending(), pending(), pending(), dropped)
        rig.socket.start()
        for (t in 1..3) {
            settle(100)
            rig.network.change(usable = false)
            runCurrent()
            rig.network.change(usable = true)
            runCurrent()
        }
        settle()
        // Three lost connects count: the refused fourth waits 8 s, not 1 s.
        assertEquals(listOf(0L, 100, 200, 300, 8_300), rig.times)
    }
}
