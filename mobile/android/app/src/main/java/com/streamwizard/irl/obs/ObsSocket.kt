package com.streamwizard.irl.obs

import android.util.Log
import com.streamwizard.irl.chat.allowedSocketUri
import com.streamwizard.irl.chat.chatBackoffMs
import com.streamwizard.irl.chat.str
import com.streamwizard.irl.net.NetworkMonitor
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsSessionUrl
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** Opens one socket to `url`: the flow gives its text frames and ends when it closes; [outgoing] frames are sent on it. */
typealias ObsConnector = (url: String, outgoing: ReceiveChannel<String>) -> Flow<String>

/**
 * The live view's socket straight to its Cloud OBS (SWIRL-431, §7.1), obs-websocket v5 JSON, open
 * between [start] and [stop]. The node did the OBS login; each connect asks [sessionUrl] for a fresh
 * single-use URL, whose ticket is the credential: it is never logged. Reconnects with [chatBackoffMs]
 * (reset once a socket stayed connected [STABLE_MS]), at once when a usable network comes back.
 * [scope] must be main-thread confined, and [request] is called on the main thread too: no locks.
 */
class ObsSocket(
    private val sessionUrl: suspend () -> ObsCommandResult<ObsSessionUrl>,
    private val network: NetworkMonitor,
    private val connect: ObsConnector,
    private val scope: CoroutineScope,
    /** A debug build also accepts `ws://localhost` (adb reverse). */
    private val debug: Boolean,
    private val random: Random = Random.Default,
    private val log: (String) -> Unit = { runCatching { Log.i(TAG, it) } },
) {
    /** Down: no socket yet; Up: identified, requests go out; Refused: the last [sessionUrl] said why not. */
    private sealed interface Link {
        data object Down : Link
        data class Refused(val error: ObsCommandError) : Link
        class Up(val out: SendChannel<String>) : Link {
            val pending = HashMap<String, CompletableDeferred<ObsCommandResult<JsonObject>>>()
        }
    }

    private val link = MutableStateFlow<Link>(Link.Down)
    private var job: Job? = null
    private var nextId = 0

    /** True while identified with OBS. */
    val connected: Flow<Boolean> = link.map { it is Link.Up }.distinctUntilChanged()

    private val _events = MutableSharedFlow<JsonObject>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** Each OBS event's `d` (`eventType`, `eventData`). */
    val events: SharedFlow<JsonObject> = _events

    private val usable = network.status.map { it.usable }.distinctUntilChanged()

    /** Connects and stays connected until [stop]. Main thread; idempotent. */
    fun start() {
        if (job?.isActive == true) return
        network.start()
        job = scope.launch { run() }
    }

    /** Closes the socket; waiting requests fail. Main thread; idempotent. */
    fun stop() {
        job?.cancel()
        job = null
        network.stop()
        link.value = Link.Down
    }

    /**
     * One request; its `responseData` (empty when none) on success. Waits [CONNECT_WAIT_MS] for a
     * connection; no answer in [REQUEST_TIMEOUT_MS] or a lost socket is UNREACHABLE.
     */
    suspend fun request(type: String, data: JsonObject? = null): ObsCommandResult<JsonObject> {
        val up = when (val l = withTimeoutOrNull(CONNECT_WAIT_MS) { link.first { it !is Link.Down } }) {
            is Link.Up -> l
            is Link.Refused -> return ObsCommandResult.Failed(l.error)
            else -> return UNREACHABLE
        }
        val id = "${++nextId}"
        val answer = CompletableDeferred<ObsCommandResult<JsonObject>>()
        up.pending[id] = answer
        return try {
            val frame = buildJsonObject {
                put("op", OP_REQUEST)
                put("d", buildJsonObject {
                    put("requestType", type)
                    put("requestId", id)
                    data?.let { put("requestData", it) }
                })
            }
            if (up.out.trySend(frame.toString()).isFailure) UNREACHABLE
            else withTimeoutOrNull(REQUEST_TIMEOUT_MS) { answer.await() } ?: UNREACHABLE
        } finally {
            up.pending.remove(id)
        }
    }

    private suspend fun run() {
        var attempt = 0
        while (true) {
            network.status.first { it.usable }
            try {
                link.value = Link.Down
                when (val session = sessionUrl()) {
                    is ObsCommandResult.Failed -> {
                        link.value = Link.Refused(session.error)
                        log("obs session refused (${session.error})")
                    }
                    is ObsCommandResult.Ok -> if (allowedSocketUri(session.value.value, debug) == null) {
                        link.value = Link.Refused(ObsCommandError.FAILED)
                        log("obs socket url refused (wss:// only; debug: also ws://localhost)")
                    } else if (session(session.value.value)) {
                        attempt = 0
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The class only: a message could quote the URL and its ticket.
                log("obs attempt failed (${e.javaClass.simpleName})")
            }
            if (!network.status.value.usable) {
                attempt++
                continue
            }
            // A change of usable (lost, or back) ends the wait; the loop's top sorts out which.
            withTimeoutOrNull(chatBackoffMs(attempt++, random)) { usable.drop(1).first() }
        }
    }

    /**
     * One socket, until it closes, no network is usable, or it is not identified [HANDSHAKE_TIMEOUT_MS]
     * after the connect; true when it stayed connected [STABLE_MS].
     */
    private suspend fun session(url: String): Boolean = coroutineScope {
        val out = Channel<String>(Channel.UNLIMITED)
        val up = Link.Up(out)
        var identified = false
        var stable = false
        val handshakeTimeout = flow<String?> {
            delay(HANDSHAKE_TIMEOUT_MS)
            if (!identified) {
                log("obs handshake timed out")
                emit(null)
            }
        }
        try {
            val frames: Flow<String?> = connect(url, out)
            // null: the socket closed, no network is usable any more, or no handshake.
            merge(frames.onCompletion { if (it == null) emit(null) }, usable.filter { !it }.map { null }, handshakeTimeout)
                .takeWhile { it != null }
                .collect { frame ->
                    if (onFrame(frame!!, up)) {
                        identified = true
                        log("obs socket connected")
                        launch {
                            delay(STABLE_MS)
                            stable = true
                        }
                    }
                }
        } finally {
            out.close()
            if (link.value === up) link.value = Link.Down
            // A copy: a request resumed inline removes its own entry.
            up.pending.values.toList().forEach { it.complete(UNREACHABLE) }
            coroutineContext.cancelChildren()
        }
        log("obs socket ended (stable=$stable)")
        stable
    }

    /** True when this frame identified the socket. */
    private fun onFrame(text: String, up: Link.Up): Boolean {
        val root = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return false
        val d = root["d"] as? JsonObject ?: return false
        when ((root["op"] as? JsonPrimitive)?.intOrNull) {
            OP_HELLO -> up.out.trySend(IDENTIFY)
            OP_IDENTIFIED -> {
                link.value = up
                return true
            }
            OP_EVENT -> _events.tryEmit(d)
            OP_RESPONSE -> d.str("requestId")?.let { up.pending.remove(it) }?.complete(responseResult(d))
        }
        return false
    }

    companion object {
        private const val TAG = "SwirlObs"
        private const val OP_HELLO = 0
        private const val OP_IDENTIFIED = 2
        private const val OP_EVENT = 5
        private const val OP_REQUEST = 6
        private const val OP_RESPONSE = 7

        /** obs-websocket's ResourceNotFound: the scene is gone. */
        private const val CODE_NOT_FOUND = 600

        /** rpcVersion 1, eventSubscriptions 132 (Scenes 1<<2, SceneItems 1<<7). The node closes the socket on any other op. */
        internal const val IDENTIFY = """{"op":1,"d":{"rpcVersion":1,"eventSubscriptions":132}}"""

        internal const val CONNECT_WAIT_MS = 5_000L
        internal const val REQUEST_TIMEOUT_MS = 10_000L
        internal const val STABLE_MS = 10_000L

        /** A socket not identified this long after the connect is given up (a stuck node). */
        internal const val HANDSHAKE_TIMEOUT_MS = 10_000L

        private val UNREACHABLE = ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)
        private val json = Json { ignoreUnknownKeys = true }

        /** An op-7 `d`: `responseData` on success; refused (code 600: UNKNOWN_SCENE); malformed: FAILED. */
        private fun responseResult(d: JsonObject): ObsCommandResult<JsonObject> {
            val status = d["requestStatus"] as? JsonObject ?: return ObsCommandResult.Failed(ObsCommandError.FAILED)
            return when ((status["result"] as? JsonPrimitive)?.booleanOrNull) {
                true -> ObsCommandResult.Ok(d["responseData"] as? JsonObject ?: JsonObject(emptyMap()))
                false -> ObsCommandResult.Failed(
                    if ((status["code"] as? JsonPrimitive)?.intOrNull == CODE_NOT_FOUND) ObsCommandError.UNKNOWN_SCENE else ObsCommandError.OBS_REFUSED,
                )
                null -> ObsCommandResult.Failed(ObsCommandError.FAILED)
            }
        }
    }
}

/**
 * [ObsConnector] over OkHttp's WebSocket. No Authorization header: the ticket in the URL is the
 * credential. Neither the URL nor OkHttp's throwables are logged (their messages can quote it).
 */
fun okHttpObsConnector(client: WebSocket.Factory): ObsConnector = { url, outgoing ->
    callbackFlow {
        val socket = client.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    trySend(text)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    channel.close()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    channel.close()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    channel.close()
                }
            },
        )
        launch { for (text in outgoing) socket.send(text) }
        awaitClose { socket.cancel() }
    }.buffer(Channel.UNLIMITED)
}

private const val NORMAL_CLOSURE = 1000
