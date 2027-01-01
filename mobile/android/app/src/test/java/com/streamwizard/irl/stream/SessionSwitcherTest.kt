package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import java.time.Instant
import kotlin.concurrent.thread
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** SW-863: [SessionSwitcher] on its own; [StreamRecoveryTest] has it inside [StreamController]. */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionSwitcherTest {
    private val pipeline = FakePipeline()
    private val api = FakeSessionApi()
    private val native = FakeSenderNative()
    private val state = MutableStateFlow(StreamState(phase = StreamPhase.STREAMING))

    private class FakeOwner : SessionSwitcher.Owner {
        override var stream: Stream? = null
        val started = mutableListOf<ProtocolUplink>()
        val abandoned = mutableListOf<LiveSession>()

        override fun takeOver(next: Stream) {
            stream = next
        }

        override fun onUplinkStarted(uplink: ProtocolUplink) {
            started += uplink
        }

        override fun abandon(session: LiveSession) {
            abandoned += session
        }
    }

    private val owner = FakeOwner()

    private fun uplink() = ProtocolUplink(pipeline, native, EmptyCoroutineContext, log = {})

    private fun TestScope.switcher(): SessionSwitcher {
        val context = StreamContext(backgroundScope, OwnerThread.current(), state, { testScheduler.currentTime * 1_000 }, { Instant.EPOCH }, {})
        return SessionSwitcher(api, pipeline, links = null, { uplink() }, StandardTestDispatcher(testScheduler), context, owner)
    }

    /** The owner streams on a session whose ingest never answers. */
    private suspend fun stream(): Stream {
        val session = (api.createSession("key-1", null, null, null) as LiveSessionResult.Success).session
        session.streamId = "stream-a"
        val uplink = uplink()
        return Stream(session, uplink, ProtocolSink(uplink, clockUs = { 0 }), null, SessionAnswer(0, 60)).also { owner.stream = it }
    }

    private fun TestScope.run(switcher: SessionSwitcher, ms: Long) {
        repeat((ms / 500).toInt()) {
            advanceTimeBy(500)
            runCurrent()
            owner.stream?.let { switcher.tick(it, NetworkStatus(usable = true, sinceUs = 0), TokenHealth.Initializing) }
            runCurrent()
        }
    }

    @Test
    fun `it moves the stream to a new session with the same key when the ingest gives no answer`() = runTest {
        val old = stream()
        val switcher = switcher()
        switcher.start()
        run(switcher, 2_500)
        assertSame(old, owner.stream)
        run(switcher, 500)
        val next = owner.stream!!
        assertEquals(listOf<String?>("key-1", "key-1"), api.createKeys)
        assertEquals(api.createdSessions[1].sessionId, next.session.sessionId)
        assertEquals(listOf(next.uplink), owner.started)
        assertEquals(listOf("removeSink", "addSink", "keyframe"), pipeline.calls)
        assertEquals(next.session.sessionId, state.value.session?.sessionId)
        assertEquals(1, state.value.sessionSwitches)
    }

    @Test
    fun `a stream stopped during the request gives its new session back and starts no sender`() = runTest {
        val old = stream()
        val switcher = switcher()
        switcher.start()
        val gate = CompletableDeferred<Unit>()
        api.createGate = gate
        run(switcher, 3_000)
        assertTrue(switcher.running)
        assertNull("nothing to wait for, the switch cleans up by itself", switcher.stop(old))
        owner.stream = null
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(api.createdSessions[1]), owner.abandoned)
        assertEquals(0, native.created.size)
        assertEquals(emptyList<String>(), pipeline.calls)
    }

    @Test
    fun `a stream that just took over has a switch to wait for`() = runTest {
        stream()
        val switcher = switcher()
        switcher.start()
        run(switcher, 3_000)
        assertNotNull(switcher.stop(owner.stream))
        assertNull("once", switcher.stop(owner.stream))
    }

    @Test
    fun `a refused request shows why and is tried again`() = runTest {
        val old = stream()
        val switcher = switcher()
        switcher.start()
        api.createResult = LiveSessionResult.RateLimited(5)
        run(switcher, 3_000)
        assertSame(old, owner.stream)
        assertEquals(1, state.value.sessionRequestsFailed)
        assertEquals(describeSessionResult(LiveSessionResult.RateLimited(5)), state.value.recoveryMessage)
        api.createResult = null
        run(switcher, 4_500)
        assertSame(old, owner.stream)
        run(switcher, 500)
        assertEquals(api.createdSessions[1], owner.stream?.session)
    }

    @Test
    fun `it stops a debug build that stops it on another thread`() = runTest {
        val switcher = switcher()
        var thrown: Throwable? = null
        thread { thrown = runCatching { switcher.stop(null) }.exceptionOrNull() }.join()
        assertTrue("$thrown", thrown is IllegalStateException)
    }

    /** SW-882: recovery was refused because another phone is live. */
    private suspend fun TestScope.liveElsewhere(): SessionSwitcher {
        stream()
        val switcher = switcher()
        switcher.start()
        api.createResult = LiveSessionResult.LiveElsewhere
        run(switcher, 3_000)
        assertEquals(RecoveryState.LIVE_ELSEWHERE, state.value.recovery)
        assertEquals("stream-a" to true, api.createStreams.last())
        return switcher
    }

    @Test
    fun `it leaves the stream on another phone until the person wants it here`() = runTest {
        val switcher = liveElsewhere()
        run(switcher, 120_000)
        assertEquals("asked once", 2, api.createStreams.size)

        api.createResult = null
        switcher.streamHere()
        run(switcher, 500)
        assertEquals("stream-a" to false, api.createStreams.last())
        val taken = owner.stream!!.session
        assertEquals(api.createdSessions.last(), taken)
        assertEquals("still the same stream", "stream-a", taken.streamId)

        // That phone went live again: recovery asks by itself, so it does not take the stream.
        api.createResult = LiveSessionResult.LiveElsewhere
        run(switcher, 30_000)
        assertEquals(4, api.createStreams.size)
        assertEquals("stream-a" to true, api.createStreams.last())
        assertEquals(RecoveryState.LIVE_ELSEWHERE, state.value.recovery)
    }

    @Test
    fun `a take-over whose answer is lost is not repeated as one`() = runTest {
        val switcher = liveElsewhere()
        api.createResult = LiveSessionResult.Failure
        switcher.streamHere()
        run(switcher, 500)
        assertEquals("stream-a" to false, api.createStreams.last())
        assertEquals(RecoveryState.NEW_SESSION, state.value.recovery)
        // The server did create the session: this stream has it, so asking again works.
        api.createResult = null
        run(switcher, 3_500)
        assertEquals("stream-a" to true, api.createStreams.last())
        assertEquals(1, state.value.sessionSwitches)
    }

    @Test
    fun `a refused take-over shows the button again`() = runTest {
        val switcher = liveElsewhere()
        api.createResult = LiveSessionResult.RateLimited(5)
        switcher.streamHere()
        run(switcher, 60_000)
        assertEquals(3, api.createStreams.size)
        assertEquals(RecoveryState.LIVE_ELSEWHERE, state.value.recovery)
    }

    @Test
    fun `any other failure keeps asking`() = runTest {
        stream()
        val switcher = switcher()
        switcher.start()
        api.createResult = LiveSessionResult.Failure
        run(switcher, 30_000)
        assertTrue("${api.createStreams.size}", api.createStreams.size >= 4)
        assertEquals(RecoveryState.NEW_SESSION, state.value.recovery)
    }
}
