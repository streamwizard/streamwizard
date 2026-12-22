package com.streamwizard.irl.chat

import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.NetworkMonitor
import com.streamwizard.irl.net.NetworkStatus
import kotlin.random.Random
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent

/** Shared fakes for [ChatSocketTest] and [ChatSocketNetworkTest] (SWIRL-64). */
internal class FakeNetwork(usable: Boolean = true) : NetworkMonitor {
    override val status = MutableStateFlow(NetworkStatus(usable, sinceUs = 0))
    var started = false
    override fun start() { started = true }
    override fun stop() { started = false }

    /** A network gained, lost or revalidated; [usable] may stay the same. */
    fun change(usable: Boolean) { status.value = NetworkStatus(usable, status.value.sinceUs + 1) }
}

/** [current] is what Supabase hands out; a refresh returns [refreshResult] and makes it current. */
internal class FakeTokens(var current: String?, var refreshResult: String? = null) : AccessTokenProvider {
    val refreshCalls = mutableListOf<String>()

    /** Runs inside each accessToken() call, before it answers. */
    var onAccess: () -> Unit = {}

    /** Thrown by the next accessToken() call, once. */
    var throwOnce: Exception? = null

    /** A refresh waits for this while set. */
    var refreshGate: CompletableDeferred<Unit>? = null

    override suspend fun accessToken(): String? {
        onAccess()
        throwOnce?.let {
            throwOnce = null
            throw it
        }
        return current
    }

    override suspend fun refreshAccessToken(rejectedToken: String): String? {
        refreshCalls += rejectedToken
        refreshGate?.await()
        refreshResult?.let { current = it }
        return refreshResult
    }
}

internal class Rig(
    scope: TestScope,
    val tokens: FakeTokens,
    vararg connections: Flow<SocketEvent>,
    val network: FakeNetwork = FakeNetwork(),
    /** After the scripted [connections]. */
    then: () -> Flow<SocketEvent> = { pending() },
) {
    private val scripts = ArrayDeque(connections.toList())

    /** (time, token) of each connect. */
    val connects = mutableListOf<Pair<Long, String>>()
    val logs = mutableListOf<String>()
    val socket = ChatSocket(
        url = "wss://ws.example.org/ws?role=subscriber&channels=x",
        tokens = tokens,
        network = network,
        connect = { _, token ->
            connects += scope.testScheduler.currentTime to token
            scripts.removeFirstOrNull() ?: then()
        },
        scope = scope.backgroundScope,
        random = object : Random() {
            override fun nextBits(bitCount: Int) = 0
        },
        log = { logs += it },
    )
    val times get() = connects.map { it.first }
    val tokensUsed get() = connects.map { it.second }
    val lines get() = socket.feed.lines.value.map { it.text }
    val state get() = socket.feed.connection.value
}

/** Runs the background loop for [ms] of virtual time (advanceUntilIdle skips background work). */
internal fun TestScope.settle(ms: Long = 60_000) {
    testScheduler.advanceTimeBy(ms)
    runCurrent()
}

internal val hello = SocketEvent.Received(ChatUpdate.Add(ChatLine("m1", ChatLineKind.MESSAGE, "u", "Alice", null, "hi")))
internal val dropped = flowOf(SocketEvent.Ended())
internal val refused = flowOf(SocketEvent.Ended(httpCode = 401))

/** A connect that never opens or ends; [onCancel] once it is closed from our side. */
internal fun pending(onCancel: () -> Unit = {}) = flow<SocketEvent> {
    try { awaitCancellation() } finally { onCancel() }
}

/** [events], then open until closed from our side ([onCancel]). */
internal fun stays(vararg events: SocketEvent, onCancel: () -> Unit = {}) = flow {
    events.forEach { emit(it) }
    try { awaitCancellation() } finally { onCancel() }
}
