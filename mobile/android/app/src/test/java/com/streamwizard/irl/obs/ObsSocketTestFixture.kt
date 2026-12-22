package com.streamwizard.irl.obs

import com.streamwizard.irl.chat.FakeNetwork
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsSessionUrl
import kotlin.random.Random
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

internal const val HELLO = """{"op":0,"d":{"obsWebSocketVersion":"5.5.0","rpcVersion":1}}"""
internal const val IDENTIFIED = """{"op":2,"d":{"negotiatedRpcVersion":1}}"""

/** An [ObsSocket] over a fake node (SWIRL-431): no real sockets, the test plays the server. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class ObsRig(private val scope: TestScope, debug: Boolean = false) {
    /** Answers of the next sessionUrl() calls; then a fresh `wss://` URL with ticket `secret-<n>`. */
    val sessionAnswers = ArrayDeque<ObsCommandResult<ObsSessionUrl>>()
    var sessions = 0

    /** Virtual time of each sessionUrl() call. */
    val sessionTimes = mutableListOf<Long>()

    /** Thrown by the next sessionUrl() call, once. */
    var throwNext: Exception? = null
    val urls = mutableListOf<String>()
    val logs = mutableListOf<String>()
    val network = FakeNetwork()
    private var server: Channel<String>? = null
    private var client: ReceiveChannel<String>? = null

    val socket = ObsSocket(
        sessionUrl = {
            sessions++
            sessionTimes += scope.testScheduler.currentTime
            throwNext?.let {
                throwNext = null
                throw it
            }
            sessionAnswers.removeFirstOrNull() ?: ObsCommandResult.Ok(ObsSessionUrl("wss://node.example/obs/instances/i1/ws?ticket=secret-$sessions"))
        },
        network = network,
        connect = { url, out ->
            urls += url
            client = out
            Channel<String>(Channel.UNLIMITED).also { server = it }.consumeAsFlow()
        },
        scope = scope.backgroundScope,
        debug = debug,
        random = object : Random() {
            override fun nextBits(bitCount: Int) = 0
        },
        log = { logs += it },
    )

    /** The frames the app sent on the current socket since the last call. */
    fun sent(): List<String> = generateSequence { client?.tryReceive()?.getOrNull() }.toList()

    /** The `d` of each request the app sent since the last [sent]. */
    fun requests(): List<JsonObject> = sent().map { Json.parseToJsonElement(it).jsonObject["d"]!!.jsonObject }

    fun serverSends(frame: String) {
        server!!.trySend(frame)
        scope.runCurrent()
    }

    fun serverCloses() {
        server!!.close()
        scope.runCurrent()
    }

    /** The transport fails with [e] (its message may quote the URL, like OkHttp's). */
    fun serverFails(e: Exception) {
        server!!.close(e)
        scope.runCurrent()
    }

    /** No log line quotes the URL or its ticket. */
    fun nothingSecretLogged() = logs.none { "secret" in it || "node.example" in it }

    /** Started and identified; the Identify frame is drained. */
    fun connect() {
        socket.start()
        scope.runCurrent()
        serverSends(HELLO)
        serverSends(IDENTIFIED)
        sent()
    }

    fun respond(id: String, result: Boolean, code: Int = 100, data: String? = null) = serverSends(
        """{"op":7,"d":{"requestType":"x","requestId":"$id","requestStatus":{"result":$result,"code":$code}""" +
            (data?.let { ""","responseData":$it""" } ?: "") + "}}",
    )
}
