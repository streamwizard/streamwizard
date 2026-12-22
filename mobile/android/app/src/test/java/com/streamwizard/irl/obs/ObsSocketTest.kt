package com.streamwizard.irl.obs

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsSessionUrl
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-431: the obs-websocket v5 socket to Cloud OBS, over a fake node. */
@OptIn(ExperimentalCoroutinesApi::class)
class ObsSocketTest {
    private val unreachable = ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)

    @Test
    fun `the handshake sends exactly the Identify, connected only after Identified`() = runTest {
        val rig = ObsRig(this)
        rig.socket.start()
        runCurrent()
        assertEquals(listOf("wss://node.example/obs/instances/i1/ws?ticket=secret-1"), rig.urls)
        assertTrue("nothing before the Hello", rig.sent().isEmpty())
        rig.serverSends(HELLO)
        assertEquals(listOf("""{"op":1,"d":{"rpcVersion":1,"eventSubscriptions":132}}"""), rig.sent())
        assertFalse(rig.socket.connected.first())
        rig.serverSends(IDENTIFIED)
        assertTrue(rig.socket.connected.first())
        rig.socket.stop()
    }

    @Test
    fun `two requests in flight are matched by requestId`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        val first = async { rig.socket.request("GetSceneList") }
        val second = async { rig.socket.request("SetCurrentProgramScene", buildJsonObject { put("sceneUuid", "b") }) }
        runCurrent()
        val (a, b) = rig.requests()
        assertEquals("GetSceneList", a["requestType"]!!.jsonPrimitive.content)
        assertNull("no empty requestData", a["requestData"])
        assertEquals(buildJsonObject { put("sceneUuid", "b") }, b["requestData"])
        val idA = a["requestId"]!!.jsonPrimitive.content
        val idB = b["requestId"]!!.jsonPrimitive.content
        assertTrue(idA != idB)
        rig.respond(idB, true)
        rig.respond(idA, true, data = """{"n":1}""")
        assertEquals(ObsCommandResult.Ok(JsonObject(emptyMap())), second.await())
        assertEquals(ObsCommandResult.Ok(buildJsonObject { put("n", 1) }), first.await())
        rig.socket.stop()
    }

    @Test
    fun `an event comes out of events`() = runTest {
        val rig = ObsRig(this)
        val events = mutableListOf<JsonObject>()
        backgroundScope.launch { rig.socket.events.collect { events += it } }
        rig.connect()
        rig.serverSends("""{"op":5,"d":{"eventType":"SceneCreated","eventIntent":4,"eventData":{"sceneName":"X"}}}""")
        assertEquals(listOf(JsonPrimitive("SceneCreated")), events.map { it["eventType"] })
        rig.socket.stop()
    }

    @Test
    fun `a request waits for the connection, then gives up after 5 s`() = runTest {
        val rig = ObsRig(this)
        val early = async { rig.socket.request("GetSceneList") }
        rig.socket.start()
        runCurrent()
        rig.serverSends(HELLO)
        rig.sent()
        rig.serverSends(IDENTIFIED)
        rig.requests().single().let { rig.respond(it["requestId"]!!.jsonPrimitive.content, true) }
        assertEquals(ObsCommandResult.Ok(JsonObject(emptyMap())), early.await())

        rig.serverCloses()
        val late = async { rig.socket.request("GetSceneList") }
        advanceTimeBy(ObsSocket.CONNECT_WAIT_MS - 1)
        assertFalse(late.isCompleted)
        advanceTimeBy(2)
        assertEquals(unreachable, late.await())
        rig.socket.stop()
    }

    @Test
    fun `no answer in 10 s is UNREACHABLE`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        val r = async { rig.socket.request("GetSceneList") }
        advanceTimeBy(ObsSocket.REQUEST_TIMEOUT_MS + 1)
        assertEquals(unreachable, r.await())
        rig.socket.stop()
    }

    @Test
    fun `a closed socket fails its requests and reconnects with a new session url`() = runTest {
        val rig = ObsRig(this)
        rig.connect()
        val r = async { rig.socket.request("GetSceneList") }
        runCurrent()
        rig.serverCloses()
        assertEquals(unreachable, r.await())
        assertFalse(rig.socket.connected.first())
        advanceTimeBy(1_001)
        assertEquals(2, rig.sessions)
        assertEquals("wss://node.example/obs/instances/i1/ws?ticket=secret-2", rig.urls.last())
        assertTrue("the url and its ticket are never logged", rig.nothingSecretLogged())
        rig.socket.stop()
    }

    @Test
    fun `a refused session is the answer to waiting requests`() = runTest {
        val rig = ObsRig(this)
        rig.sessionAnswers += ObsCommandResult.Failed(ObsCommandError.NOT_RUNNING)
        val r = async { rig.socket.request("GetSceneList") }
        runCurrent()
        rig.socket.start()
        runCurrent()
        assertEquals(ObsCommandResult.Failed(ObsCommandError.NOT_RUNNING), r.await())
        assertTrue(rig.urls.isEmpty())
        rig.socket.stop()
    }

    @Test
    fun `only wss is opened, ws only to localhost in a debug build`() = runTest {
        val rig = ObsRig(this)
        rig.sessionAnswers += ObsCommandResult.Ok(ObsSessionUrl("ws://example.com/obs/instances/i1/ws?ticket=secret-x"))
        rig.socket.start()
        runCurrent()
        assertTrue(rig.urls.isEmpty())
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), rig.socket.request("GetSceneList"))
        advanceTimeBy(1_001)
        assertEquals("the next session's wss:// url is opened", 1, rig.urls.size)
        rig.socket.stop()

        val debug = ObsRig(this, debug = true)
        debug.sessionAnswers += ObsCommandResult.Ok(ObsSessionUrl("ws://localhost:8080/obs/instances/i1/ws?ticket=t"))
        debug.socket.start()
        runCurrent()
        assertEquals(listOf("ws://localhost:8080/obs/instances/i1/ws?ticket=t"), debug.urls)
        debug.socket.stop()
    }

    private class FakeSocket(private val request: Request, val listener: WebSocketListener) : WebSocket {
        val sent = mutableListOf<String>()
        var cancelled = false
        override fun request() = request
        override fun queueSize() = 0L
        override fun send(text: String) = sent.add(text)
        override fun send(bytes: ByteString) = false
        override fun close(code: Int, reason: String?) = true
        override fun cancel() {
            cancelled = true
        }
    }

    @Test
    fun `the OkHttp connector sends no Authorization header and passes frames both ways`() = runTest {
        var socket: FakeSocket? = null
        val factory = object : WebSocket.Factory {
            override fun newWebSocket(request: Request, listener: WebSocketListener) = FakeSocket(request, listener).also { socket = it }
        }
        val out = Channel<String>(Channel.UNLIMITED)
        var frames: List<String>? = null
        val job = launch { frames = okHttpObsConnector(factory)("wss://node.example/ws?ticket=t", out).toList() }
        runCurrent()
        val s = socket!!
        assertNull(s.request().header("Authorization"))
        out.trySend("""{"op":1}""")
        s.listener.onMessage(s, "hello")
        runCurrent()
        assertEquals(listOf("""{"op":1}"""), s.sent)
        s.listener.onClosed(s, 1000, "")
        runCurrent()
        assertTrue(job.isCompleted)
        assertEquals(listOf("hello"), frames)
        assertTrue(s.cancelled)
    }
}
