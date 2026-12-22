package com.streamwizard.irl.chat

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-64: the chat socket's start/stop and token rules. Network and backoff: [ChatSocketNetworkTest]. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatSocketTest {

    /** Open for [ChatSocket.STABLE_MS] (and a bit), then revoked by the server. */
    private val stableThenRevoked = flow {
        emit(SocketEvent.Opened)
        delay(ChatSocket.STABLE_MS + 1)
        emit(SocketEvent.Ended(closeCode = 4001))
    }

    @Test
    fun `connects with the token, shows lines, and stop closes it`() = runTest {
        var cancelled = false
        val rig = Rig(this, FakeTokens("jwt-1"), stays(SocketEvent.Opened, hello) { cancelled = true })
        rig.socket.start()
        runCurrent()
        assertTrue(rig.network.started)
        assertEquals(listOf("jwt-1"), rig.tokensUsed)
        assertEquals(ChatConnection.CONNECTED, rig.state)
        assertEquals(listOf("hi"), rig.lines)
        rig.socket.stop()
        runCurrent()
        assertTrue(cancelled)
        assertFalse(rig.network.started)
        assertEquals(ChatConnection.OFF, rig.state)
        assertEquals(listOf("hi"), rig.lines) // a stop keeps the lines
    }

    @Test
    fun `start twice is one socket`() = runTest {
        val rig = Rig(this, FakeTokens("jwt"), stays(SocketEvent.Opened))
        rig.socket.start()
        rig.socket.start()
        settle()
        assertEquals(1, rig.connects.size)
    }

    @Test
    fun `stop during the backoff, then start, is one socket`() = runTest {
        val rig = Rig(this, FakeTokens("jwt"), dropped, stays(SocketEvent.Opened))
        rig.socket.start()
        settle(500)
        rig.socket.stop()
        settle(100)
        rig.socket.start()
        settle()
        assertEquals(listOf(0L, 600L), rig.times)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `stop during a refresh, then start, is one socket`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val rig = Rig(this, FakeTokens("old", "new").apply { refreshGate = gate }, refused, stays(SocketEvent.Opened))
        rig.socket.start()
        runCurrent()
        assertEquals(listOf("old"), rig.tokens.refreshCalls)
        rig.socket.stop()
        rig.socket.start()
        runCurrent()
        gate.complete(Unit) // the old refresh answers: its loop is gone
        settle()
        assertEquals(listOf("old", "old"), rig.tokensUsed)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `a 401 refreshes the token once and retries at once`() = runTest {
        val rig = Rig(this, FakeTokens("old", "new"), refused, stays(SocketEvent.Opened))
        rig.socket.start()
        runCurrent()
        assertEquals(listOf("old"), rig.tokens.refreshCalls)
        assertEquals(listOf(0L to "old", 0L to "new"), rig.connects)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `a 401 that keeps coming back refreshes only once, backing off`() = runTest {
        val rig = Rig(this, FakeTokens("old", "new"), then = { refused })
        rig.socket.start()
        settle(120_000)
        assertEquals(listOf("old"), rig.tokens.refreshCalls)
        assertEquals(listOf(0L, 0, 1_000, 3_000, 7_000, 15_000, 31_000, 61_000, 91_000), rig.times)
        assertEquals(listOf("old") + List(8) { "new" }, rig.tokensUsed)
    }

    @Test
    fun `open then revoked at once, again and again - one refresh per token, growing backoff`() = runTest {
        val revoked = stays(SocketEvent.Opened, SocketEvent.Ended(closeCode = 4001))
        val rig = Rig(this, FakeTokens("t1", "t2"), revoked, revoked, revoked)
        rig.socket.start()
        settle()
        assertEquals(listOf("t1"), rig.tokens.refreshCalls)
        assertEquals(listOf(0L to "t1", 0L to "t2", 1_000L to "t2", 3_000L to "t2"), rig.connects)
    }

    @Test
    fun `a socket that stayed open and is then revoked refreshes at once`() = runTest {
        val rig = Rig(this, FakeTokens("t1", "t2"), stableThenRevoked, stableThenRevoked, stays(SocketEvent.Opened))
        rig.socket.start()
        settle()
        assertEquals(listOf("t1", "t2"), rig.tokens.refreshCalls)
        assertEquals(listOf(0L to "t1", 10_001L to "t2", 20_002L to "t2"), rig.connects)
        assertEquals(ChatConnection.CONNECTED, rig.state)
    }

    @Test
    fun `no token is a failed attempt - lines kept, backing off, connects once a token is back`() = runTest {
        val rig = Rig(this, FakeTokens(null), stays(SocketEvent.Opened))
        rig.socket.feed.apply(hello.update)
        rig.socket.start()
        settle(2_500)
        assertTrue(rig.connects.isEmpty())
        assertEquals(ChatConnection.CONNECTING, rig.state)
        rig.tokens.current = "jwt" // supabase-kt refreshed after a RefreshFailure
        settle(500)
        assertEquals(listOf(3_000L), rig.times)
        assertEquals(ChatConnection.CONNECTED, rig.state)
        assertEquals(listOf("hi"), rig.lines)
    }

    @Test
    fun `a failed refresh while still signed in backs off, a later one connects`() = runTest {
        val rig = Rig(this, FakeTokens("old", refreshResult = null), refused, refused, stays(SocketEvent.Opened))
        rig.socket.feed.apply(hello.update)
        rig.socket.start()
        runCurrent()
        assertEquals(ChatConnection.CONNECTING, rig.state)
        rig.tokens.refreshResult = "new" // the refresh endpoint is reachable again
        settle()
        assertEquals(listOf("old", "old"), rig.tokens.refreshCalls)
        assertEquals(listOf(0L to "old", 1_000L to "old", 1_000L to "new"), rig.connects)
        assertEquals(ChatConnection.CONNECTED, rig.state)
        assertEquals(listOf("hi"), rig.lines)
    }

    @Test
    fun `a token provider that throws is a failed attempt, logged by class only`() = runTest {
        val tokens = FakeTokens("jwt").apply { throwOnce = IllegalStateException("Authorization: Bearer secret") }
        val rig = Rig(this, tokens, stays(SocketEvent.Opened))
        rig.socket.start()
        settle()
        assertEquals(listOf(1_000L), rig.times)
        assertEquals(ChatConnection.CONNECTED, rig.state)
        assertTrue(rig.logs.toString(), rig.logs.any { "IllegalStateException" in it })
        assertFalse(rig.logs.toString(), rig.logs.any { "secret" in it || "Bearer" in it })
    }
}
