package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.RenewSessionResult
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Session renewal (SWIRL-140) in [StreamController], with the fakes of [StreamRecoveryTest]: a
 * short `expires_in` from [FakeSessionApi] makes the renewal come within seconds.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamRenewalTest {

    private val pipeline = FakePipeline()
    private val api = FakeSessionApi()
    private val foreground = FakeForeground()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val net = FakeNetwork()
    private val health = MutableStateFlow<TokenHealth>(TokenHealth.Ok(Instant.parse("2026-11-23T12:00:00Z")))
    private val logs = CopyOnWriteArrayList<String>()
    private val wallNow = Instant.parse("2026-11-23T20:00:00Z")

    private fun TestScope.controller() = StreamController(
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
        wallClock = { wallNow },
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    /** Advances the clock in 100 ms steps, letting the control thread run after each. */
    private fun TestScope.advance(ms: Long) {
        var left = ms
        while (left > 0) {
            val step = minOf(left, 100)
            advanceTimeBy(step)
            settle()
            left -= step
        }
    }

    /** Streaming from 0 (the create answer) with a connected sender, at 5 s; pipeline calls cleared. */
    private fun TestScope.connected(c: StreamController) {
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        native.callbacks!!.onState(1)
        advance(5_000)
        pipeline.calls.clear()
    }

    /** Nothing of the sender, the session or the pipeline changed since [connected]. */
    private fun assertSenderUntouched() {
        assertEquals("no new session", 1, api.createKeys.size)
        assertEquals("no new sender", 1, native.created.size)
        assertTrue("sender not destroyed", native.destroyed.isEmpty())
        assertEquals("pipeline not touched", emptyList<String>(), pipeline.calls.filter { it != "keyframe" && !it.startsWith("bitrate") })
    }

    @Test
    fun `a short session is renewed in place while connected, sender untouched`() = runTest {
        api.defaultExpiresInS = 20
        api.renewExpiresInS = 20
        val c = controller()
        connected(c)
        val session = api.createdSessions.single()
        val statusBefore = streamNotificationText(c.state.value)
        assertTrue(statusBefore, statusBefore.startsWith("connected · "))
        assertEquals(RenewalState.SCHEDULED, c.state.value.renewal)
        assertEquals(10_000_000L, c.state.value.nextRenewalAtUs)

        advance(4_900) // 9.9 s: not yet
        assertEquals(emptyList<String>(), api.renewCalls)
        advance(600) // due at 10 s (t + E - E/2), seen on the next refresh tick
        assertEquals(listOf(session.sessionId), api.renewCalls)
        assertEquals(1, c.state.value.sessionRenewals)
        assertEquals(0, c.state.value.sessionRenewFailures)
        assertEquals(FakeSessionApi.RENEWED_EXPIRES_AT, session.expiresAt)
        assertEquals(FakeSessionApi.RENEWED_EXPIRES_AT, c.state.value.session?.expiresAt)
        assertEquals(session.sessionId, c.state.value.session?.sessionId)
        assertTrue(logs.any { it == "session ${session.sessionId} renewed, expires_at 2026-11-24T12:00:00Z" })
        assertSenderUntouched()
        // The streamer sees nothing of it.
        assertEquals(statusBefore.substringBefore(" · "), streamNotificationText(c.state.value).substringBefore(" · "))
        assertEquals(RecoveryState.NONE, c.state.value.recovery)

        // The next one from the new expires_in: 10 s after the answer.
        advance(10_000)
        assertEquals(2, api.renewCalls.size)
        assertEquals(2, c.state.value.sessionRenewals)
        assertSenderUntouched()
        assertTrue(logs.none { "live_key" in it })
        c.stop()
        settle()
        assertEquals(listOf(session.sessionId), api.endCalls)
    }

    @Test
    fun `the default 24 h session is not renewed within a short stream`() = runTest {
        val c = controller()
        connected(c)
        advance(120_000)
        assertEquals(emptyList<String>(), api.renewCalls)
        assertEquals(23 * 3_600_000_000L, c.state.value.nextRenewalAtUs)
    }

    @Test
    fun `without expires_in the expiry is timed from expires_at against the wall clock`() = runTest {
        api.defaultExpiresInS = null
        api.expiresAt = wallNow.plusSeconds(30)
        val c = controller()
        connected(c)
        advance(9_900) // 14.9 s
        assertEquals(emptyList<String>(), api.renewCalls)
        advance(600) // due at 15 s
        assertEquals(1, api.renewCalls.size)
    }

    @Test
    fun `a due renewal waits for a connected sender`() = runTest {
        api.defaultExpiresInS = 20
        val c = controller()
        connected(c)
        // At 8 s the ingest stops answering while the network is out: recovery waits too.
        advance(3_000)
        net.flow.value = NetworkStatus(usable = false, sinceUs = testScheduler.currentTime * 1_000)
        native.callbacks!!.onState(2)
        advance(10_000)
        assertEquals(emptyList<String>(), api.renewCalls)
        assertEquals(RenewalState.WAITING, c.state.value.renewal)

        native.callbacks!!.onState(1)
        net.flow.value = NetworkStatus(usable = true, sinceUs = testScheduler.currentTime * 1_000)
        advance(600)
        assertEquals(1, api.renewCalls.size)
        assertEquals(1, c.state.value.sessionRenewals)
        assertEquals(1, api.createKeys.size)
    }

    @Test
    fun `a failure is retried after 5 s, a 404 stops for good`() = runTest {
        api.defaultExpiresInS = 20
        api.renewResults.addAll(listOf(RenewSessionResult.Failed(503), RenewSessionResult.Gone))
        val c = controller()
        connected(c)
        advance(5_500) // 10.5 s
        assertEquals(1, api.renewCalls.size)
        assertEquals(1, c.state.value.sessionRenewFailures)
        assertEquals("HTTP 503", c.state.value.renewalMessage)
        assertEquals(15_000_000L, c.state.value.nextRenewalAtUs)
        advance(4_400) // 14.9 s
        assertEquals(1, api.renewCalls.size)
        advance(600)
        assertEquals("then the 404", 2, api.renewCalls.size)
        assertEquals(RenewalState.STOPPED, c.state.value.renewal)
        assertNull(c.state.value.nextRenewalAtUs)
        advance(300_000)
        assertEquals(2, api.renewCalls.size)
        assertEquals(2, c.state.value.sessionRenewFailures)
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertSenderUntouched()
    }

    @Test
    fun `a 401 pauses renewal until the token is refreshed`() = runTest {
        api.defaultExpiresInS = 20
        api.renewResults.add(RenewSessionResult.NotSignedIn(401))
        val c = controller()
        connected(c)
        advance(5_500)
        assertEquals(1, api.renewCalls.size)
        assertEquals(RenewalState.LOGIN_PAUSED, c.state.value.renewal)
        advance(300_000)
        assertEquals("no repeated 401s", 1, api.renewCalls.size)
        health.value = TokenHealth.Ok(Instant.parse("2026-11-23T13:00:00Z"))
        advance(600)
        assertEquals(2, api.renewCalls.size)
        assertEquals(1, c.state.value.sessionRenewals)
        // The streamer's status line shows nothing of it.
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · "))
    }

    @Test
    fun `a hanging request times out after 10 s and the next waits 5 s`() = runTest {
        api.defaultExpiresInS = 20
        api.renewGate = CompletableDeferred()
        val c = controller()
        connected(c)
        advance(5_500) // 10.5 s: in flight
        assertEquals(1, api.renewCalls.size)
        assertEquals(RenewalState.IN_FLIGHT, c.state.value.renewal)
        advance(10_000) // 20.5 s: timed out at 20 s
        assertEquals(1, c.state.value.sessionRenewFailures)
        assertEquals("timed out", c.state.value.renewalMessage)
        assertEquals(1, api.renewCalls.size)
        advance(5_000) // 25.5 s
        assertEquals(2, api.renewCalls.size)
        api.renewGate!!.complete(Unit)
        advance(600)
        assertEquals(1, c.state.value.sessionRenewals)
        assertEquals(1, c.state.value.sessionRenewFailures)
        assertSenderUntouched()
    }

    @Test
    fun `a recovery switch schedules from the new session and keeps the count`() = runTest {
        api.expiresIns.addAll(listOf(20L, 40L))
        val c = controller()
        connected(c)
        advance(5_500)
        assertEquals(1, c.state.value.sessionRenewals)

        native.callbacks!!.onState(2) // refused: switch to a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, native.created.size)
        val second = api.createdSessions[1]
        val switchedAtMs = testScheduler.currentTime
        native.callbacks!!.onState(1)
        advance(19_000)
        assertEquals("not before the new session's half-life", 1, api.renewCalls.size)
        advance(1_500)
        assertEquals(listOf(api.createdSessions[0].sessionId, second.sessionId), api.renewCalls)
        assertTrue(testScheduler.currentTime - switchedAtMs >= 20_000)
        assertEquals(2, c.state.value.sessionRenewals)
        assertEquals(FakeSessionApi.RENEWED_EXPIRES_AT, second.expiresAt)
        assertEquals(2, native.created.size)
    }

    @Test
    fun `stop cancels a renewal in flight and a new stream starts the count again`() = runTest {
        api.defaultExpiresInS = 20
        val gate = CompletableDeferred<Unit>()
        api.renewGate = gate
        val c = controller()
        connected(c)
        advance(5_500)
        assertEquals(1, api.renewCalls.size)
        c.stop()
        settle()
        gate.complete(Unit)
        advance(30_000)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(RenewalState.IDLE, c.state.value.renewal)
        assertEquals(0, c.state.value.sessionRenewals)
        assertEquals(1, api.renewCalls.size)
        assertEquals(listOf(api.createdSessions[0].sessionId), api.endCalls)

        api.renewGate = null
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        native.callbacks!!.onState(1)
        advance(10_600)
        assertEquals(2, api.renewCalls.size)
        assertEquals(api.createdSessions[1].sessionId, api.renewCalls[1])
        assertEquals(1, c.state.value.sessionRenewals)
        c.stop()
        settle()
    }
}
