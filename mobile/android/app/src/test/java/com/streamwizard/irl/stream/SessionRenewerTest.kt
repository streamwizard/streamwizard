package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.RenewSessionResult
import com.streamwizard.irl.net.UplinkState
import java.time.Instant
import kotlin.concurrent.thread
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

/** SW-863: [SessionRenewer] on its own; [StreamRenewalTest] has it inside [StreamController]. */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionRenewerTest {
    private val api = FakeSessionApi().apply { defaultExpiresInS = 20 }
    private val state = MutableStateFlow(StreamState(phase = StreamPhase.STREAMING))
    private val logs = mutableListOf<String>()

    private fun TestScope.context() =
        StreamContext(backgroundScope, OwnerThread.current(), state, { testScheduler.currentTime * 1_000 }, { Instant.EPOCH }, { logs += it })

    private suspend fun session(): LiveSession = (api.createSession(null, null, null, null) as LiveSessionResult.Success).session

    /** Ticks every 500 ms for [ms], connected. */
    private fun TestScope.run(renewer: SessionRenewer, ms: Long, switching: Boolean = false) {
        repeat((ms / 500).toInt()) {
            advanceTimeBy(500)
            runCurrent()
            renewer.tick(UplinkState.CONNECTED, switching, TokenHealth.Initializing)
            runCurrent()
        }
    }

    @Test
    fun `it renews the session it was started on at half its life, and counts it`() = runTest {
        val context = context()
        val renewer = SessionRenewer(api, context)
        val s = session()
        renewer.start(s, SessionAnswer.now(s, context))
        run(renewer, 9_500)
        assertEquals(emptyList<String>(), api.renewCalls)
        run(renewer, 500)
        assertEquals(listOf(s.sessionId), api.renewCalls)
        run(renewer, 500)
        assertEquals(1, state.value.sessionRenewals)
        assertEquals(FakeSessionApi.RENEWED_EXPIRES_AT, s.expiresAt)
    }

    @Test
    fun `it waits while the stream moves to a new session, then renews that one`() = runTest {
        val context = context()
        val renewer = SessionRenewer(api, context)
        val old = session()
        renewer.start(old, SessionAnswer.now(old, context))
        run(renewer, 15_000, switching = true)
        assertEquals(emptyList<String>(), api.renewCalls)
        val next = session()
        renewer.switchTo(next, SessionAnswer.now(next, context))
        run(renewer, 10_000)
        assertEquals(listOf(next.sessionId), api.renewCalls)
    }

    @Test
    fun `an answer after the stream stopped changes nothing`() = runTest {
        val context = context()
        val renewer = SessionRenewer(api, context)
        val s = session()
        renewer.start(s, SessionAnswer.now(s, context))
        val gate = CompletableDeferred<Unit>()
        api.renewGate = gate
        run(renewer, 10_000)
        assertEquals(1, api.renewCalls.size)
        renewer.stop()
        val stopped = state.value
        gate.complete(Unit)
        runCurrent()
        assertEquals(stopped, state.value)
        assertEquals(Instant.EPOCH, s.expiresAt)
        run(renewer, 30_000)
        assertEquals("nothing left to renew", 1, api.renewCalls.size)
    }

    @Test
    fun `a failure is on the test screen and in the log`() = runTest {
        api.renewResults += RenewSessionResult.Failed(503, null)
        val context = context()
        val renewer = SessionRenewer(api, context)
        val s = session()
        renewer.start(s, SessionAnswer.now(s, context))
        assertNull(state.value.renewalMessage)
        run(renewer, 10_500)
        assertEquals("HTTP 503", state.value.renewalMessage)
        assertEquals(1, state.value.sessionRenewFailures)
        assertTrue(logs.any { "renew failed: HTTP 503" in it })
    }

    @Test
    fun `it stops a debug build that starts it on another thread`() = runTest {
        val context = context()
        val renewer = SessionRenewer(api, context)
        val s = session()
        var thrown: Throwable? = null
        thread { thrown = runCatching { renewer.start(s, SessionAnswer.now(s, context)) }.exceptionOrNull() }.join()
        assertTrue("$thrown", thrown is IllegalStateException)
    }
}
