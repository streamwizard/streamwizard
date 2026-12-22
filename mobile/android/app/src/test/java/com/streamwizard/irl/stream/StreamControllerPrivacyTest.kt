package com.streamwizard.irl.stream

import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.gl.StreamCover.None
import com.streamwizard.irl.media.gl.StreamCover.Privacy
import com.streamwizard.irl.media.gl.StreamCover.StartingSoon
import com.streamwizard.irl.net.FakeSenderNative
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-441: privacy survives a restart, and its scene reaches the ingest over the stream's own links. */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamControllerPrivacyTest {
    private val pipeline = FakePipeline()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val store = InMemoryPrivacyStore()
    private var scene: String? = "scene-p"

    private fun TestScope.controller() = StreamController(
        pipeline = pipeline,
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
        privacyStore = store,
        privacyScene = { scene },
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

    private val sent get() = native.privacyCalls.toList()

    @Test
    fun `privacy on at process start, cover and mute in the first state, the pipeline muted before anything runs`() = runTest {
        store.on = true
        val c = controller()
        assertEquals(Privacy, c.state.value.cover)
        assertTrue(c.state.value.micMuted)
        assertFalse("the normal default: mic on after privacy goes off", c.state.value.mutedBeforeCover)
        assertEquals(listOf("muted true"), pipeline.calls.filter { it.startsWith("muted") })
        assertTrue("muted before the first call into the pipeline", pipeline.mutedNow && pipeline.calls.first() == "muted true")
        c.toggleStreamCover(Privacy)
        assertEquals(None, c.state.value.cover)
        assertFalse(c.state.value.micMuted)
        assertFalse(store.on)
    }

    @Test
    fun `off at process start, nothing restored, nothing sent`() = runTest {
        val c = controller()
        assertEquals(None, c.state.value.cover)
        assertFalse(c.state.value.micMuted)
        streaming(c)
        assertEquals(emptyList<Pair<Long, String?>>(), sent)
        c.stop()
        settle()
    }

    @Test
    fun `only privacy is saved, not Starting soon`() = runTest {
        val c = controller()
        c.toggleStreamCover(Privacy)
        assertTrue(store.on)
        c.toggleStreamCover(StartingSoon)
        assertFalse(store.on)
        c.toggleStreamCover(Privacy)
        assertTrue(store.on)
        c.toggleStreamCover(Privacy)
        assertFalse(store.on)
    }

    @Test
    fun `a start and the stream it runs never turn privacy off`() = runTest {
        store.on = true
        val c = controller()
        streaming(c)
        c.stop()
        settle()
        assertEquals(Privacy, c.state.value.cover)
        assertTrue(store.on)
    }

    @Test
    fun `while live, on sends the scene at once, a scene change the new one, off null`() = runTest {
        val c = controller()
        streaming(c)
        c.toggleStreamCover(Privacy)
        assertEquals(listOf(42L to "scene-p"), sent)
        scene = "scene-q"
        c.privacySceneChanged()
        c.privacySceneChanged()
        assertEquals(listOf(42L to "scene-p", 42L to "scene-q"), sent)
        scene = null
        c.privacySceneChanged()
        scene = "scene-p"
        c.privacySceneChanged()
        c.toggleStreamCover(StartingSoon)
        assertEquals(listOf(42L to "scene-p", 42L to "scene-q", 42L to null, 42L to "scene-p", 42L to null), sent)
        c.stop()
        settle()
    }

    @Test
    fun `no scene set, the cover only, nothing sent`() = runTest {
        scene = null
        val c = controller()
        streaming(c)
        c.toggleStreamCover(Privacy)
        c.toggleStreamCover(Privacy)
        assertEquals(emptyList<Pair<Long, String?>>(), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a stream that starts while privacy is on gets the scene right after its start`() = runTest {
        val c = controller()
        c.toggleStreamCover(Privacy)
        assertEquals("no uplink yet", emptyList<Pair<Long, String?>>(), sent)
        streaming(c)
        assertEquals(listOf(42L to "scene-p"), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a stream after a restart with privacy still on gets the scene right after its start`() = runTest {
        store.on = true
        val c = controller()
        streaming(c)
        assertEquals(listOf(42L to "scene-p"), sent)
        c.stop()
        settle()
    }

    @Test
    fun `a session switch while privacy is on sends the scene to the new sender, not while off`() = runTest {
        val c = controller()
        streaming(c)
        native.callbacks!!.onState(1)
        advance(5_000)
        c.toggleStreamCover(Privacy)
        native.callbacks!!.onState(2) // refused: a new session
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(1, c.state.value.sessionSwitches)
        assertEquals(listOf(42L to "scene-p", 43L to "scene-p"), sent)

        c.toggleStreamCover(Privacy)
        assertEquals(43L to null, sent.last())
        native.callbacks!!.onState(1)
        advance(5_000)
        native.callbacks!!.onState(2)
        advance(SessionRecovery.NO_ANSWER_AFTER_CONNECTED_MS + 600) // the stall grace, then the switch
        assertEquals(2, c.state.value.sessionSwitches)
        assertEquals("nothing to the third sender", 3, sent.size)
        c.stop()
        settle()
    }
}
