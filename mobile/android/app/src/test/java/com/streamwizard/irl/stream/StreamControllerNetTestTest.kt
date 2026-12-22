package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.NetTest
import com.streamwizard.irl.net.ProtocolUplink
import java.time.Instant
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-493: the debug bad-connection test starts at Normal, ends with the stream, survives a recovery session. */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamControllerNetTestTest {
    private val native = FakeSenderNative()
    private val control = QueueExecutor()

    private fun TestScope.controller() = StreamController(
        pipeline = FakePipeline(),
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, native, EmptyCoroutineContext, log = {}) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = {},
        network = FakeNetwork(),
        tokenHealth = MutableStateFlow<TokenHealth>(TokenHealth.Ok(Instant.parse("2026-11-22T12:00:00Z"))),
        cameraAvailability = FakeCameraAvailability(),
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    private fun TestScope.advance(ms: Long) = repeat((ms / 100).toInt()) {
        advanceTimeBy(100)
        settle()
    }

    private fun TestScope.streaming(c: StreamController) {
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
    }

    /** A recovery session: the ingest refuses the running one. */
    private fun TestScope.recover(c: StreamController, switches: Int) {
        native.callbacks!!.onState(1)
        advance(5_000)
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(switches, c.state.value.sessionSwitches)
    }

    private val sent get() = native.netTestCalls.toList()

    @Test
    fun `a stream starts at Normal and sends nothing for it`() = runTest {
        val c = controller()
        streaming(c)
        assertEquals(NetTest.NORMAL, c.netTest.value)
        assertEquals(emptyList<Pair<Long, Int>>(), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a choice goes to the running sender at once`() = runTest {
        val c = controller()
        streaming(c)
        c.setNetTest(NetTest.KBPS_300)
        c.setNetTest(NetTest.NO_SIGNAL)
        c.setNetTest(NetTest.NORMAL)
        assertEquals(listOf(42L to 300, 42L to -1, 42L to 0), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a recovery session keeps the choice, Normal is not sent again`() = runTest {
        val c = controller()
        streaming(c)
        c.setNetTest(NetTest.NO_SIGNAL)
        recover(c, 1)
        assertEquals(NetTest.NO_SIGNAL, c.netTest.value)
        assertEquals(listOf(42L to -1, 43L to -1), sent)

        c.setNetTest(NetTest.NORMAL)
        recover(c, 2)
        assertEquals("nothing to the third sender", listOf(42L to -1, 43L to -1, 43L to 0), sent)
        c.stop()
        settle()
    }

    @Test
    fun `stop returns to Normal and the next stream starts there`() = runTest {
        val c = controller()
        streaming(c)
        c.setNetTest(NetTest.KBPS_500)
        c.stop()
        settle()
        assertEquals(NetTest.NORMAL, c.netTest.value)
        assertEquals("the session end turns the sender's test off itself", listOf(42L to 500), sent)
        streaming(c)
        assertEquals(NetTest.NORMAL, c.netTest.value)
        assertEquals(listOf(42L to 500), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a choice with no stream is only kept, a start clears it`() = runTest {
        val c = controller()
        c.setNetTest(NetTest.KBPS_700)
        assertEquals(emptyList<Pair<Long, Int>>(), sent)
        streaming(c)
        assertEquals(NetTest.NORMAL, c.netTest.value)
        assertEquals(emptyList<Pair<Long, Int>>(), sent)
        c.stop()
        settle()
    }

    @Test
    fun `the live view says what runs in words`() {
        assertNull(NetTest.NORMAL.banner)
        assertEquals("Test: 300 kbit/s", NetTest.KBPS_300.banner)
        assertEquals("Test: 2000 kbit/s", NetTest.KBPS_2000.banner)
        assertEquals("Test: no signal", NetTest.NO_SIGNAL.banner)
        assertEquals(listOf(0, 2000, 1000, 700, 500, 300, -1), NetTest.entries.map { it.wire })
    }
}
