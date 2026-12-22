package com.streamwizard.irl.chat

import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-64: OkHttp WebSocket callbacks to [SocketEvent]s, with a fake socket factory (no network). */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatSocketConnectorTest {

    private class FakeSocket(private val request: Request) : WebSocket {
        var closedWith: Int? = null
        var cancelled = false
        override fun request() = request
        override fun queueSize() = 0L
        override fun send(text: String) = false
        override fun send(bytes: ByteString) = false
        override fun close(code: Int, reason: String?): Boolean {
            closedWith = code
            return true
        }
        override fun cancel() {
            cancelled = true
        }
    }

    private class FakeFactory : WebSocket.Factory {
        lateinit var request: Request
        lateinit var listener: WebSocketListener
        lateinit var socket: FakeSocket
        override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
            this.request = request
            this.listener = listener
            return FakeSocket(request).also { socket = it }
        }
    }

    private fun response(request: Request, code: Int) =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("x").build()

    private val chatFrame = """{"type":"channel.chat.message","payload":{"chatter_user_id":"1","chatter_user_name":"A","message_id":"m","message":{"text":"hi"},"color":""}}"""

    /** Runs the connector against [factory], drives the listener with [drive], returns the events. */
    private fun events(drive: (FakeFactory) -> Unit): Pair<FakeFactory, List<SocketEvent>> {
        val factory = FakeFactory()
        var events = emptyList<SocketEvent>()
        runTest {
            val job = launch { events = okHttpChatConnector(factory)("wss://ws.example.org/ws?role=subscriber&channels=x", "secret-jwt").toList() }
            runCurrent()
            drive(factory)
            runCurrent()
            assertTrue("the flow ends with Ended", job.isCompleted)
        }
        return factory to events
    }

    @Test
    fun `the token is a bearer header, not in the url`() {
        val (factory, _) = events { it.listener.onFailure(it.socket, IOException("x"), null) }
        assertEquals("Bearer secret-jwt", factory.request.header("Authorization"))
        assertTrue(!factory.request.url.toString().contains("secret"))
    }

    @Test
    fun `open, frames, then the server's close - answered with a normal close`() {
        val (factory, events) = events {
            val response = response(it.request, 101)
            it.listener.onOpen(it.socket, response)
            it.listener.onMessage(it.socket, chatFrame)
            it.listener.onMessage(it.socket, "not json") // dropped
            it.listener.onClosing(it.socket, 4001, "credential revoked")
            it.listener.onClosed(it.socket, 4001, "credential revoked") // after the end: ignored
        }
        assertEquals(SocketEvent.Opened, events[0])
        assertTrue(events[1] is SocketEvent.Received)
        assertEquals(listOf(SocketEvent.Ended(closeCode = 4001)), events.drop(2))
        assertEquals(1000, factory.socket.closedWith)
    }

    @Test
    fun `a refused handshake ends with its http code, a dropped socket with none`() {
        val (_, refused) = events { it.listener.onFailure(it.socket, IOException("Expected HTTP 101"), response(it.request, 401)) }
        assertEquals(listOf(SocketEvent.Ended(httpCode = 401)), refused)
        val (factory, dropped) = events { it.listener.onFailure(it.socket, IOException("reset"), null) }
        assertEquals(listOf(SocketEvent.Ended()), dropped)
        assertNull(dropped.single().let { (it as SocketEvent.Ended).closeCode })
        assertTrue("closed from our side too", factory.socket.cancelled)
    }
}
