package com.streamwizard.irl.obs

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-431: [ObsSocket] when the node, the network or the transport misbehaves. */
@OptIn(ExperimentalCoroutinesApi::class)
class ObsSocketFailureTest {
    private val unreachable = ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)
    private val empty = ObsCommandResult.Ok(JsonObject(emptyMap()))

    /** Moves virtual time by [ms] and runs what is due then. */
    private fun TestScope.wait(ms: Long) {
        advanceTimeBy(ms)
        runCurrent()
    }

    @Test
    fun `a node that never says Hello is given up, then the normal backoff`() = runTest {
        val rig = ObsRig(this)
        rig.socket.start()
        runCurrent()
        wait(ObsSocket.HANDSHAKE_TIMEOUT_MS)
        assertEquals(1, rig.sessions)
        wait(1_000)
        // Attempt not reset: the second timeout waits 2 s.
        wait(ObsSocket.HANDSHAKE_TIMEOUT_MS)
        wait(2_000)
        assertEquals(listOf(0L, 11_000L, 23_000L), rig.sessionTimes)
        rig.socket.stop()
    }

    @Test
    fun `a node that never answers the Identify is given up`() = runTest {
        val rig = ObsRig(this)
        rig.socket.start()
        runCurrent()
        rig.serverSends(HELLO)
        assertEquals(listOf(ObsSocket.IDENTIFY), rig.sent())
        wait(ObsSocket.HANDSHAKE_TIMEOUT_MS - 1)
        assertEquals(1, rig.sessions)
        wait(1)
        wait(1_000)
        assertEquals(listOf(0L, 11_000L), rig.sessionTimes)
        rig.socket.stop()
    }

    @Test
    fun `an identified socket is not timed out`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        wait(ObsSocket.HANDSHAKE_TIMEOUT_MS * 3)
        assertEquals(1, rig.sessions)
        assertTrue(rig.socket.connected.first())
        rig.socket.stop()
    }

    @Test
    fun `stop fails a request that waits for its answer`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        val r = async { rig.socket.request("GetSceneList") }
        runCurrent()
        rig.socket.stop()
        runCurrent()
        assertEquals(unreachable, r.await())
    }

    @Test
    fun `malformed frames are ignored and the session goes on`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        val r = async { rig.socket.request("GetSceneList") }
        runCurrent()
        val id = rig.requests().single()["requestId"]!!.jsonPrimitive.content
        for (frame in listOf(
            "not json",
            "[1,2]",
            """{"op":7}""",
            """{"op":"7","d":{}}""",
            """{"op":42,"d":{}}""",
            """{"op":7,"d":{"requestId":"999","requestStatus":{"result":true,"code":100}}}""",
            // A number is not the string id, even when its text matches.
            """{"op":7,"d":{"requestId":$id,"requestStatus":{"result":true,"code":100}}}""",
        )) rig.serverSends(frame)
        assertFalse(r.isCompleted)
        rig.respond(id, true)
        rig.respond(id, false, 204)
        assertEquals("the first answer counts", empty, r.await())
        val next = async { rig.socket.request("GetSceneList") }
        runCurrent()
        rig.respond(rig.requests().single()["requestId"]!!.jsonPrimitive.content, true)
        assertEquals(empty, next.await())
        assertEquals(1, rig.sessions)
        rig.socket.stop()
    }

    @Test
    fun `refused sessions back off, 1 s doubling`() = runTest {
        val rig = ObsRig(this)
        repeat(4) { rig.sessionAnswers += ObsCommandResult.Failed(ObsCommandError.NOT_RUNNING) }
        rig.socket.start()
        runCurrent()
        wait(7_000)
        assertEquals(listOf(0L, 1_000L, 3_000L, 7_000L), rig.sessionTimes)
        rig.socket.stop()
    }

    @Test
    fun `closes before the stable time back off, a stable session resets it`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        rig.serverCloses()
        wait(1_000)
        rig.serverCloses()
        wait(2_000)
        rig.serverCloses()
        wait(4_000)
        assertEquals(listOf(0L, 1_000L, 3_000L, 7_000L), rig.sessionTimes)
        rig.serverSends(HELLO)
        rig.serverSends(IDENTIFIED)
        wait(ObsSocket.STABLE_MS)
        rig.serverCloses()
        wait(1_000)
        assertEquals(17_000L + 1_000L, rig.sessionTimes.last())
        rig.socket.stop()
    }

    @Test
    fun `a lost network ends the session, the next session waits for a usable one`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        rig.network.change(false)
        runCurrent()
        assertFalse(rig.socket.connected.first())
        wait(120_000)
        assertEquals(1, rig.sessions)
        rig.network.change(true)
        runCurrent()
        assertEquals(2, rig.sessions)
        rig.socket.stop()
    }

    @Test
    fun `failures never log the url or its ticket`() = runTest {
        val rig = ObsRig(this)
        rig.throwNext = IOException("cannot reach wss://node.example/obs/instances/i1/ws?ticket=secret-0")
        rig.socket.start()
        runCurrent()
        wait(1_000)
        rig.serverFails(IOException("failed wss://node.example/obs/instances/i1/ws?ticket=secret-2"))
        assertEquals(listOf("obs attempt failed (IOException)", "obs attempt failed (IOException)"), rig.logs)
        assertTrue(rig.nothingSecretLogged())
        rig.socket.stop()
    }

    private class FakeSocket(private val request: Request, val listener: WebSocketListener) : WebSocket {
        var closedWith: Int? = null
        var cancelled = false
        override fun request() = request
        override fun queueSize() = 0L
        override fun send(text: String) = true
        override fun send(bytes: ByteString) = false
        override fun close(code: Int, reason: String?): Boolean {
            closedWith = code
            return true
        }
        override fun cancel() {
            cancelled = true
        }
    }

    /** Runs the OkHttp connector, ends it with [end]; returns the socket once the flow is over. */
    private fun connectorEndedBy(end: (FakeSocket) -> Unit): FakeSocket {
        var socket: FakeSocket? = null
        val factory = object : WebSocket.Factory {
            override fun newWebSocket(request: Request, listener: WebSocketListener) = FakeSocket(request, listener).also { socket = it }
        }
        runTest {
            val job = launch { okHttpObsConnector(factory)("wss://node.example/ws?ticket=t", Channel()).toList() }
            runCurrent()
            end(socket!!)
            runCurrent()
            assertTrue("the flow ended", job.isCompleted)
        }
        return socket!!
    }

    @Test
    fun `the connector ends on a failure and on the server's close`() {
        assertTrue(connectorEndedBy { it.listener.onFailure(it, IOException("reset"), null) }.cancelled)
        val closed = connectorEndedBy { it.listener.onClosing(it, 4000, "bye") }
        assertEquals("answered with a normal close", 1000, closed.closedWith)
        assertTrue(closed.cancelled)
    }
}
