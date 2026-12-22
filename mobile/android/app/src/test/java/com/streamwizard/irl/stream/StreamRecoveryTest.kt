package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.settings.InMemoryIngestRegions
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Session recovery (SWIRL-132) in [StreamController], with the same fakes as
 * [StreamControllerTest]: [FakeSenderNative] states drive the real [ProtocolUplink], [FakeNetwork]
 * the default network, and the test clock is the controller's clock.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamRecoveryTest {

    private val pipeline = FakePipeline()
    private val api = FakeSessionApi()
    private val foreground = FakeForeground()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val net = FakeNetwork()
    private val health = MutableStateFlow<TokenHealth>(TokenHealth.Ok(Instant.parse("2026-11-22T12:00:00Z")))
    private val logs = CopyOnWriteArrayList<String>()

    private val regions = InMemoryIngestRegions()

    private fun TestScope.controller() = StreamController(
        regions = regions,
        pipeline = pipeline,
        api = api,
        foreground = foreground,
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, native, EmptyCoroutineContext, log = { m -> logs += m }) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = { logs += it },
        endAttempts = 3,
        endRetryDelayMs = 1_000,
        network = net,
        tokenHealth = health,
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    /** Advances the clock in refresh-sized steps, letting the control thread run after each. */
    private fun TestScope.advance(ms: Long) {
        var left = ms
        while (left > 0) {
            val step = minOf(left, 100)
            advanceTimeBy(step)
            settle()
            left -= step
        }
    }

    /** Streaming with a connected sender for 5 s. */
    private fun TestScope.connected(c: StreamController) {
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertTrue(net.running)
        native.callbacks!!.onState(1)
        advance(5_000)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
        assertEquals(1, api.createKeys.size)
    }

    @Test
    fun `start sends the saved region, a switch keeps the old session's region and the saved choice`() = runTest {
        regions.saveRegion("eu-west")
        val c = controller()
        connected(c)
        assertEquals(listOf<String?>("eu-west"), api.createRegions)

        regions.saveRegion("us-east") // changed while live: only for the next stream
        api.answerRegion = { null } // even a different answer must not reset the saved choice here
        native.callbacks!!.onState(2) // refused: switch to a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(listOf<String?>("eu-west", "eu-west"), api.createRegions)
        assertEquals("us-east", regions.loadRegion())
        c.stop()
        settle()
    }

    @Test
    fun `a ready session fetched with another delay is replaced at start, a capped one is kept`() = runTest {
        regions.saveStreamDelayMs(7_500)
        api.latencies += 5_000 // capped by the server: still the session asked for 7500
        val c = controller()
        c.getSession()
        settle()
        assertEquals(StreamPhase.READY, c.state.value.phase)
        regions.saveStreamDelayMs(1_000) // changed after Get session
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(listOf<Int?>(7_500, 1_000), api.createLatencies)
        assertTrue("the stale session's secret is wiped", api.createdSessions[0].isSpent)
        c.stop()
        settle()

        c.getSession()
        settle()
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals("same delay: no new create", 3, api.createLatencies.size)
        c.stop()
        settle()
    }

    @Test
    fun `a ready session asked with another key is replaced at start, an auto-picked one is kept`() = runTest {
        api.answerKeyId = { it ?: "auto-1" } // the server names the key it picked
        val c = controller()
        c.getSession()
        settle()
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals("asked without a key and none saved: kept", 1, api.createKeys.size)
        c.stop()
        settle()

        c.getSession()
        settle()
        regions.saveKeyId("key-2") // picked after Get session
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(listOf<String?>(null, null, "key-2"), api.createKeys)
        assertTrue("the stale session's secret is wiped", api.createdSessions[1].isSpent)
        c.stop()
        settle()
    }

    @Test
    fun `a ready session asked with another auto-grow is replaced at start, a switch keeps the old max`() = runTest {
        val c = controller()
        c.getSession()
        settle()
        regions.saveAutoGrow(true) // turned on after Get session
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(listOf<Int?>(null, 10_000), api.createMaxes)
        assertTrue("the stale session's secret is wiped", api.createdSessions[0].isSpent)
        assertEquals("the sender runs at the max", 10_000, native.created.last().latencyMs)
        assertEquals(10_000, c.state.value.session?.latencyMaxMs)
        native.callbacks!!.onState(1) // connected
        advance(5_000)

        regions.saveAutoGrow(false) // changed while live: only for the next stream
        native.callbacks!!.onState(2) // refused: switch to a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(listOf<Int?>(null, 10_000, 10_000), api.createMaxes)
        assertEquals("the switched sender runs at the max too", 10_000, native.created.last().latencyMs)
        c.stop()
        settle()
    }

    @Test
    fun `a switch sends the key the server picked, not none`() = runTest {
        api.answerKeyId = { it ?: "auto-1" }
        val c = controller()
        connected(c)
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(listOf<String?>(null, "auto-1"), api.createKeys)
        settle()
    }

    @Test
    fun `start asks for the saved delay, a switch asks for the old session's delay`() = runTest {
        regions.saveStreamDelayMs(7_500)
        api.latencies += 5_000 // the server capped it
        val c = controller()
        connected(c)
        assertEquals(listOf<Int?>(7_500), api.createLatencies)

        regions.saveStreamDelayMs(1_000) // changed while live: only for the next stream
        native.callbacks!!.onState(2) // refused: switch to a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(listOf<Int?>(7_500, 5_000), api.createLatencies)
        c.stop()
        settle()
    }

    @Test
    fun `each sender takes its session's latency budget, also after a switch`() = runTest {
        // The first session states 4 s, the next one 1.5 s, the third none (an old rest-api).
        api.latencies.addAll(listOf(4_000, 1_500, null))
        val c = controller()
        connected(c)
        assertEquals(4_000, native.created.single().latencyMs)
        assertEquals(4_000, c.state.value.session?.latencyMs)
        assertEquals(4_000, c.state.value.uplink?.latencyMs)
        assertFalse(c.state.value.uplink!!.latencyIsFallback)

        native.callbacks!!.onState(2) // refused: switch to a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, native.created.size)
        assertEquals("the new session's own budget", 1_500, native.created[1].latencyMs)
        assertEquals(1_500, c.state.value.session?.latencyMs)
        advance(600) // the next refresh tick publishes the new sender's status
        assertEquals(1_500, c.state.value.uplink?.latencyMs)
        assertTrue(logs.any { it.contains("-> ${api.createdSessions[1].sessionId}") && it.contains("latency 1500 ms") })

        native.callbacks!!.onState(1)
        advance(5_000)
        native.callbacks!!.onState(2) // again: the next session has no latency_ms
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 1_200) // the stall grace, then the switch
        assertEquals(3, native.created.size)
        assertEquals("fallback without latency_ms", 2_000, native.created[2].latencyMs)
        assertTrue(c.state.value.session!!.latencyIsFallback)
        assertTrue(c.state.value.uplink!!.latencyIsFallback)
        assertTrue(logs.any { it.contains("latency 2000 ms (fallback") })
        c.stop()
        settle()
    }

    @Test
    fun `a session switch keeps the encoder's bitrate and the new sender starts from it`() = runTest {
        val c = controller()
        connected(c)
        assertEquals(2_500, native.created.single().startBitrateKbps)
        // The ingest raised it, then the sender's fallback cut it.
        native.callbacks!!.onBitrateTarget(4_000)
        native.callbacks!!.onBitrateTarget(2_000)
        assertEquals(2_000_000, pipeline.videoBitrateBps)
        pipeline.calls.clear()

        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, native.created.size)
        assertEquals("from the encoder's current bitrate", 2_000, native.created[1].startBitrateKbps)
        assertEquals(8_000, native.created[1].maxBitrateKbps)
        assertTrue("the encoder is not touched", pipeline.calls.none { it.startsWith("bitrate") || it == "start" || it == "stop" })
        assertEquals(2_000_000, pipeline.videoBitrateBps)
        // The new session's first target takes over.
        native.callbacks!!.onBitrateTarget(2_500)
        assertEquals(2_500_000, pipeline.videoBitrateBps)
        c.stop()
        settle()
    }

    @Test
    fun `the streamer's maximum carries over to the new session's sender`() = runTest {
        val c = controller()
        connected(c)
        native.callbacks!!.onBitrateTarget(5_000)
        c.setMaxBitrate(3_000)
        assertEquals(3_000_000, pipeline.videoBitrateBps)

        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, native.created.size)
        assertEquals(3_000, native.created[1].startBitrateKbps)
        advance(600) // the next refresh tick publishes the new sender's status
        assertEquals(3_000, c.state.value.uplink?.bitrateMaxKbps)
        native.callbacks!!.onBitrateTarget(6_000) // the new session's first target
        assertEquals("still capped", 3_000_000, pipeline.videoBitrateBps)
        c.setMaxBitrate(4_000) // and the new sender takes live changes
        assertEquals(4_000_000, pipeline.videoBitrateBps)
        c.stop()
        settle()
    }

    @Test
    fun `lost frames count for the whole stream across a switch, and start at 0 with the next stream`() = runTest {
        val c = controller()
        connected(c)
        // The old sender dropped 1 + 2 + 3 + 4 + 5 frames (queue full, not connected, gated, rejected, pacer),
        // 5 of them before the first keyframe (SWIRL-348: no stream yet, not lost);
        // its callback reports them, and its close reads them once more.
        val old = LongArray(SenderStats.LEN).also { a -> a[0] = 1; a[5] = 1; a[6] = 2; a[7] = 3; a[8] = 4; a[34] = 5; a[45] = 5 }
        native.statsArray = old
        native.callbacks!!.onStats(old)
        advance(600)
        assertEquals(10L, c.state.value.framesLost)

        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(1, c.state.value.sessionSwitches)
        // The new sender starts from 0; the stream keeps the old one's losses. Its start-up drops are a
        // real gap for the viewer, who had the old session's stream.
        native.callbacks!!.onStats(LongArray(SenderStats.LEN).also { it[0] = 1; it[5] = 1; it[6] = 2; it[45] = 2 })
        native.callbacks!!.onState(1)
        advance(1_000)
        assertEquals(10L, c.state.value.framesLostBefore)
        assertEquals(13L, c.state.value.framesLost)

        c.stop()
        settle()
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(0L, c.state.value.framesLostBefore)
        assertFalse(c.state.value.senderSwitched)
        c.stop()
        settle()
    }

    @Test
    fun `the mute survives a session switch and shows during it`() = runTest {
        val c = controller()
        connected(c)
        c.setMicMuted(true)
        pipeline.calls.clear()

        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(1, c.state.value.sessionSwitches)
        assertEquals(RecoveryState.NEW_SESSION, c.state.value.recovery)
        assertTrue(c.state.value.micMuted)
        assertTrue("the pipeline was not reset", pipeline.mutedNow)
        assertTrue(pipeline.calls.none { it.startsWith("muted") })
        assertEquals("reconnecting: new session · mic muted · ", streamNotificationText(c.state.value).substringBeforeLast("· ") + "· ")

        native.callbacks!!.onState(1)
        advance(1_000)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · mic muted · "))
        assertEquals(NotificationMuteAction.UNMUTE, notificationMuteAction(c.state.value))
        c.stop()
        settle()
    }

    @Test
    fun `a refused session is replaced once by a new session, sender and keyframe, camera untouched`() = runTest {
        regions.saveKeyId("key-1")
        val c = controller()
        connected(c)
        regions.saveKeyId("key-2") // picked while live: only for the next stream
        val first = api.createdSessions.single()
        val firstHandle = 42L
        pipeline.calls.clear()

        native.callbacks!!.onState(2) // the restarted ingest refuses the session: disconnected
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch

        assertEquals("exactly one request", 2, api.createKeys.size)
        assertEquals("the stream's key id, not the new pick", listOf<String?>("key-1", "key-1"), api.createKeys)
        val second = api.createdSessions[1]
        assertEquals(2, native.created.size)
        assertEquals(second.sessionId, native.created[1].sessionIdHex)
        assertTrue("old sender destroyed", firstHandle in native.destroyed)
        // SWIRL-137: a switch sends no session end (the new session takes the output over).
        assertEquals(listOf(firstHandle), native.skippedEnd.toList())
        assertTrue(native.ended.isEmpty())
        assertEquals(listOf("removeSink", "addSink", "keyframe"), pipeline.calls)
        assertEquals(second.sessionId, c.state.value.session?.sessionId)
        assertEquals(1, c.state.value.sessionSwitches)
        assertEquals(RecoveryState.NEW_SESSION, c.state.value.recovery)
        assertTrue(streamNotificationText(c.state.value), streamNotificationText(c.state.value).startsWith("reconnecting: new session · "))

        // The old secret is never used again: one sender per secret.
        assertTrue(first.isSpent)
        assertThrows(IllegalStateException::class.java) { first.takeSecret() }
        assertArrayEquals(ByteArray(32) { (it + 2).toByte() }, native.created[1].secretCopy)
        assertFalse(native.created[1].secretCopy.contentEquals(native.created[0].secretCopy))
        assertTrue("no session end for the revoked one", api.endCalls.isEmpty())

        native.callbacks!!.onState(1) // the new session is answered
        advance(600)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · "))
        advance(60_000)
        assertEquals(2, api.createKeys.size)
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)

        c.stop()
        // Stop does send it, for the current sender only.
        assertEquals(listOf(43L), native.ended.toList())
        settle()
        assertEquals("only the current session is ended", listOf(second.sessionId), api.endCalls)
        assertEquals(listOf(firstHandle), native.skippedEnd.toList())
        assertFalse(net.running)
    }

    @Test
    fun `a network outage after which the old session answers keeps the session`() = runTest {
        val c = controller()
        connected(c)
        net.flow.value = NetworkStatus(usable = false, sinceUs = testScheduler.currentTime * 1_000)
        advance(3_000)
        native.callbacks!!.onState(2)
        advance(600)
        assertEquals(RecoveryState.WAITING_FOR_NETWORK, c.state.value.recovery)
        assertTrue(streamNotificationText(c.state.value).startsWith("waiting for network · "))
        advance(7_000)
        net.flow.value = NetworkStatus(usable = true, sinceUs = testScheduler.currentTime * 1_000)
        advance(1_000)
        native.callbacks!!.onState(1)
        advance(30_000)
        assertEquals(1, api.createKeys.size)
        assertEquals(1, native.created.size)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
    }

    @Test
    fun `failed requests back off, never overlap, and the next one succeeds`() = runTest {
        val c = controller()
        connected(c)
        api.createResult = LiveSessionResult.Failure
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 100) // the request goes out when the stall grace ends
        assertEquals(2, api.createKeys.size)
        assertEquals(RecoveryState.NEW_SESSION, c.state.value.recovery)
        assertEquals("Network or server error", c.state.value.recoveryMessage)
        assertEquals(1, c.state.value.sessionRequestsFailed)
        advance(2_000)
        assertEquals("3 s backoff", 2, api.createKeys.size)
        advance(1_500)
        assertEquals(3, api.createKeys.size)
        advance(5_000)
        assertEquals("6 s backoff", 3, api.createKeys.size)
        api.createResult = null
        advance(1_500)
        assertEquals(4, api.createKeys.size)
        assertEquals(1, c.state.value.sessionSwitches)
        assertEquals(2, native.created.size)
    }

    @Test
    fun `a create without a definite answer still switches when the old sender reconnects`() = runTest {
        val c = controller()
        connected(c)
        api.createResult = LiveSessionResult.Failure // timed out: the server may have revoked ours
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 100)
        assertEquals(2, api.createKeys.size)
        api.createResult = null
        native.callbacks!!.onState(1) // the old sender reconnects
        advance(600)
        assertEquals("the stream flows", RecoveryState.NONE, c.state.value.recovery)
        assertEquals(0, c.state.value.sessionSwitches)
        advance(3_000)
        assertEquals("requested again after the backoff", 3, api.createKeys.size)
        assertEquals(1, c.state.value.sessionSwitches)
    }

    @Test
    fun `a definite failure ends recovery when the old sender reconnects`() = runTest {
        val c = controller()
        connected(c)
        api.createResult = LiveSessionResult.Unavailable // 503: no session was created
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 100)
        assertEquals(2, api.createKeys.size)
        native.callbacks!!.onState(1)
        advance(60_000)
        assertEquals(2, api.createKeys.size)
        assertEquals(0, c.state.value.sessionSwitches)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
    }

    @Test
    fun `a slow request is the only one in flight`() = runTest {
        val c = controller()
        connected(c)
        val gate = CompletableDeferred<Unit>()
        api.createGate = gate
        native.callbacks!!.onState(2)
        advance(60_000)
        assertEquals(2, api.createKeys.size)
        assertEquals(RecoveryState.NEW_SESSION, c.state.value.recovery)
        gate.complete(Unit)
        advance(600)
        assertEquals(2, api.createKeys.size)
        assertEquals(1, c.state.value.sessionSwitches)
    }

    @Test
    fun `stop during the request wipes and ends the new session and starts no sender`() = runTest {
        val c = controller()
        connected(c)
        val first = api.createdSessions.single()
        val gate = CompletableDeferred<Unit>()
        api.createGate = gate
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, api.createKeys.size)
        c.stop()
        settle()
        gate.complete(Unit)
        settle()
        val second = api.createdSessions[1]
        assertTrue(second.isSpent)
        assertTrue(second.secret.all { it == 0.toByte() })
        assertEquals(1, native.created.size)
        assertEquals(setOf(first.sessionId, second.sessionId), api.endCalls.toSet())
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(RecoveryState.NONE, c.state.value.recovery)
    }

    @Test
    fun `not signed in pauses recovery until the token is refreshed`() = runTest {
        val c = controller()
        connected(c)
        api.createResult = LiveSessionResult.NotSignedIn
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, api.createKeys.size)
        assertEquals(RecoveryState.LOGIN_EXPIRED, c.state.value.recovery)
        assertTrue(streamNotificationText(c.state.value).startsWith("reconnect paused: login expired · "))
        advance(120_000)
        assertEquals("no repeated 401s", 2, api.createKeys.size)
        api.createResult = null
        health.value = TokenHealth.Ok(Instant.parse("2026-11-22T13:00:00Z"))
        advance(600)
        assertEquals(3, api.createKeys.size)
        assertEquals(1, c.state.value.sessionSwitches)
    }

    @Test
    fun `nothing is requested before streaming or while connected`() = runTest {
        val c = controller()
        connected(c)
        advance(120_000)
        assertEquals(1, api.createKeys.size)
        assertEquals(0, c.state.value.sessionSwitches)
        assertTrue(logs.none { "live_key" in it })
    }
}
