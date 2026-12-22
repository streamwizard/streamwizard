package com.streamwizard.irl.chat

import android.util.Log
import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.NetworkMonitor
import java.net.URI
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** What one connection reports. */
sealed interface SocketEvent {
    data object Opened : SocketEvent
    data class Received(val update: ChatUpdate) : SocketEvent

    /** The connection is over: [httpCode] of a refused handshake, [closeCode] of a close; both null: dropped. */
    data class Ended(val httpCode: Int? = null, val closeCode: Int? = null) : SocketEvent
}

/** Opens one connection to `url` with the bearer `token`; the flow ends with [SocketEvent.Ended]. */
typealias ChatConnector = (url: String, token: String) -> Flow<SocketEvent>

/**
 * The built-in chat's ws-server subscriber socket (SWIRL-64), open between [start] and [stop]:
 * reconnects with [chatBackoffMs] (reset once a socket stayed open [STABLE_MS]), at once when a
 * usable network comes back; refreshes the token on a refused handshake (HTTP 401) or a revoked
 * socket (close 4001), but never twice for the same refreshed token before one stays open. No
 * token (Supabase between refreshes, or offline) is a failed attempt like any other: a real
 * sign-out comes from the auth state ([WsSubscriber.stopAndClear] in AppContainer). The token goes only into the
 * connector's `Authorization` header: never into the URL or a log line. [scope] must be
 * main-thread confined (Dispatchers.Main.immediate): [start], [stop] and the loop share state
 * without locks.
 */
class ChatSocket(
    private val url: String,
    private val tokens: AccessTokenProvider,
    private val network: NetworkMonitor,
    private val connect: ChatConnector,
    private val scope: CoroutineScope,
    val feed: ChatFeed = ChatFeed(),
    private val random: Random = Random.Default,
    private val log: (String) -> Unit = { Log.i(TAG, it) },
    /** What the log lines call this socket. */
    private val label: String = "chat",
) {
    private var job: Job? = null

    /** Usable or not, from now on: only the transitions, not every network gained or lost. */
    private val usable = network.status.map { it.usable }.distinctUntilChanged()

    /** Connects and stays connected until [stop]. Main thread; idempotent. */
    fun start() {
        if (job?.isActive == true) return
        network.start()
        job = scope.launch { run() }
    }

    /** Closes the socket; the lines stay. Main thread; idempotent. */
    fun stop() {
        job?.cancel()
        job = null
        network.stop()
        feed.setConnection(ChatConnection.OFF)
    }

    private suspend fun run() {
        var attempt = 0
        // The token the last refresh gave: rejected again, it is not refreshed again until a socket stays open.
        var lastRefreshed: String? = null
        var retryWith: String? = null
        while (true) {
            feed.setConnection(ChatConnection.CONNECTING)
            awaitNetwork()
            try {
                val token = retryWith ?: tokens.accessToken()
                retryWith = null
                if (token != null) {
                    val end = session(token)
                    // Not on a mere open: open-then-4001 would refresh and reconnect with no wait, forever.
                    if (end.stable) {
                        lastRefreshed = null
                        attempt = 0
                    }
                    if (end.rejected && token != lastRefreshed) {
                        retryWith = tokens.refreshAccessToken(token)
                        lastRefreshed = retryWith
                        if (retryWith != null) continue
                    }
                    if (end.networkLost) {
                        // Retried as soon as the network is back, but counted: a flapping network gets the backoff.
                        if (!end.opened) attempt++
                        continue
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The class only: a message could quote a request header. Then the normal backoff.
                log("$label attempt failed (${e.javaClass.simpleName})")
            }
            // The network died during the attempt (e.g. in a token call): wait for it, OFFLINE after the grace.
            if (!network.status.value.usable) {
                attempt++
                continue
            }
            feed.setConnection(ChatConnection.CONNECTING)
            // A change of usable (lost, or back) ends the wait; the loop's top sorts out which.
            withTimeoutOrNull(chatBackoffMs(attempt++, random)) { usable.drop(1).first() }
        }
    }

    /** Returns once a network is usable; OFFLINE only after [OFFLINE_GRACE_MS] (a monitor starts unusable until its first callback). */
    private suspend fun awaitNetwork() {
        if (network.status.value.usable) return
        if (withTimeoutOrNull(OFFLINE_GRACE_MS) { network.status.first { it.usable } } != null) return
        feed.setConnection(ChatConnection.OFFLINE)
        network.status.first { it.usable }
        feed.setConnection(ChatConnection.CONNECTING)
    }

    /**
     * One connection, until it ends or no network is usable. A switch between usable networks is
     * left to the 10 s ping and the OS closing the socket: a healthy socket is not dropped for it.
     */
    private suspend fun session(token: String): SessionEnd = coroutineScope {
        var opened = false
        var stable = false
        val last = merge(connect(url, token), usable.filter { !it }.map { NetworkLost })
            .onEach {
                when (it) {
                    SocketEvent.Opened -> {
                        opened = true
                        feed.setConnection(ChatConnection.CONNECTED)
                        launch {
                            delay(STABLE_MS)
                            stable = true
                        }
                    }
                    is SocketEvent.Received -> feed.apply(it.update)
                    else -> Unit
                }
            }
            .first { it is SocketEvent.Ended || it === NetworkLost }
        coroutineContext.cancelChildren()
        val ended = last as? SocketEvent.Ended
        log("$label socket ended (opened=$opened stable=$stable http=${ended?.httpCode} close=${ended?.closeCode} networkLost=${ended == null})")
        val rejected = ended?.httpCode == HTTP_UNAUTHORIZED || ended?.closeCode == CLOSE_REVOKED
        SessionEnd(opened, stable, rejected, networkLost = ended == null)
    }

    private class SessionEnd(val opened: Boolean, val stable: Boolean, val rejected: Boolean, val networkLost: Boolean)

    /** No network is usable any more while connected or connecting. */
    private data object NetworkLost : SocketEvent

    companion object {
        private const val TAG = "SwirlChat"
        private const val HTTP_UNAUTHORIZED = 401

        /** ws-server's close code for a socket whose credential was revoked (modules/revoke). */
        private const val CLOSE_REVOKED = 4001

        /** A socket open this long resets the backoff: accept-then-close does not reconnect every second. */
        internal const val STABLE_MS = 10_000L

        internal const val OFFLINE_GRACE_MS = 1_000L
    }
}

private const val FIRST_BACKOFF_MS = 1_000L
private const val MAX_BACKOFF_MS = 30_000L

/** Wait before reconnect [attempt] (0 = first): 1 s doubling to 30 s, minus up to 25 % jitter. */
internal fun chatBackoffMs(attempt: Int, random: Random): Long {
    val ceiling = minOf(MAX_BACKOFF_MS, FIRST_BACKOFF_MS shl attempt.coerceIn(0, 5))
    return ceiling - random.nextLong(ceiling / 4 + 1)
}

/**
 * The subscriber URL `<origin>/ws?role=subscriber&channels=...` built from [origin]'s scheme,
 * host and port, or null when the origin is refused: it must be `wss://`, or in a [debug] build
 * `ws://localhost` (adb reverse; the debug network config allows cleartext only there). No token:
 * that rides in the header.
 */
fun chatSocketUrl(origin: String, debug: Boolean, channels: List<String> = CHAT_CHANNELS): String? {
    val uri = allowedSocketUri(origin, debug) ?: return null
    val port = if (uri.port == -1) "" else ":${uri.port}"
    return "${uri.scheme.lowercase()}://${uri.host}$port/ws?role=subscriber&channels=${channels.joinToString(",")}"
}

/** [url] parsed, or null when it may not be opened: `wss://`, or in a [debug] build `ws://localhost` only. */
internal fun allowedSocketUri(url: String, debug: Boolean): URI? {
    val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
    val host = uri.host?.takeIf { it.isNotEmpty() } ?: return null
    val scheme = uri.scheme?.lowercase()
    return uri.takeIf { scheme == "wss" || (debug && scheme == "ws" && host.equals("localhost", ignoreCase = true)) }
}

/** [ChatConnector] over OkHttp's WebSocket ([OkHttpClient]); frames are parsed on OkHttp's reader thread. */
fun okHttpChatConnector(client: WebSocket.Factory): ChatConnector = { url, token ->
    callbackFlow {
        val request = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        val socket = client.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    trySend(SocketEvent.Opened)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    parseChatFrame(text)?.let { trySend(SocketEvent.Received(it)) }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    end(SocketEvent.Ended(closeCode = code))
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = end(SocketEvent.Ended(closeCode = code))

                // The throwable is not logged: OkHttp's messages can quote the request.
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                    end(SocketEvent.Ended(httpCode = response?.code))

                private fun end(event: SocketEvent.Ended) {
                    trySend(event)
                    channel.close()
                }
            },
        )
        awaitClose { socket.cancel() }
    }.buffer(Channel.UNLIMITED)
}

private const val NORMAL_CLOSURE = 1000
