package com.streamwizard.irl.stream

import com.streamwizard.irl.net.EndSessionResult
import com.streamwizard.irl.net.FakeNetworkSource
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.settings.InMemoryStreamSettings
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [StreamController]'s state machine with fakes: the test thread is "main" (a test dispatcher),
 * the control thread is a [QueueExecutor] the test runs by hand, the sender is
 * [FakeSenderNative] behind a real [ProtocolUplink].
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamControllerTest {

    private val pipeline = FakePipeline()
    private val api = FakeSessionApi()
    private val foreground = FakeForeground()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val logs = CopyOnWriteArrayList<String>()
    private val settings = InMemoryStreamSettings()
    private val availability = FakeCameraAvailability()

    private fun TestScope.controller(
        createContext: CoroutineContext = EmptyCoroutineContext,
        scope: CoroutineScope = backgroundScope,
        links: LinkManager? = null,
    ) = StreamController(
        links = links,
        settings = settings,
        pipeline = pipeline,
        api = api,
        foreground = foreground,
        scope = scope,
        control = control,
        newUplink = { ProtocolUplink(it, native, createContext, log = { m -> logs += m }) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = { logs += it },
        endAttempts = 3,
        endRetryDelayMs = 1_000,
        cameraAvailability = availability,
    )

    /** Lets main and the control thread run until both are idle (no timers). */
    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    private fun TestScope.streaming(c: StreamController) {
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
    }

    @Test
    fun `links - the sender starts on wifi, gains cellular at its own ingest, and the requests end with the stream`() = runTest {
        val source = FakeNetworkSource()
        val links = LinkManager(source, executor = { it.run() }, log = { logs += it })
        val c = controller(links = links)
        val public = IngestEndpoint("203.0.113.7", 7001)
        c.start(IngestEndpoint("10.0.2.2", 7000), allowSoftware = false, withAudio = true, cellularOverride = public)
        assertEquals("requested at start, while the session is created", 4, source.requests.size)
        source.available(LinkTransport.WIFI, 100)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        val created = native.created.single()
        assertEquals(Triple(0, LinkKind.WIFI.wireValue, 100L), Triple(created.linkId, created.linkKind, created.networkHandle))
        assertEquals("10.0.2.2", created.host)

        source.available(LinkTransport.CELLULAR, 200)
        val add = native.linkCalls.single()
        assertEquals(listOf("add", "1", "2", "200", "203.0.113.7", "7001"), listOf(add.op, add.linkId, add.linkKind, add.networkHandle, add.host, add.port).map { it.toString() })
        assertFalse("never logged", logs.any { it.contains("203.0.113.7") })

        c.stop()
        settle()
        assertTrue("released with the stream", source.requests.isEmpty())
    }

    @Test
    fun `start goes through foreground, session, sender and pipeline to streaming`() = runTest {
        val c = controller()
        c.start(IngestEndpoint("10.0.2.2", 7000), allowSoftware = true, withAudio = true)
        assertEquals(StreamPhase.STARTING, c.state.value.phase)
        assertEquals("service first, while the app is in front", 1, foreground.starts)
        assertTrue(c.state.value.needsForeground)

        runCurrent() // session created, sender started; the pipeline waits for the control thread
        val s = api.createdSessions.single()
        val created = native.created.single()
        assertEquals(s.sessionId, created.sessionIdHex)
        assertEquals("10.0.2.2", created.host)
        assertEquals(StreamPhase.STARTING, c.state.value.phase)
        assertFalse(pipeline.calls.contains("start"))

        settle()
        val st = c.state.value
        assertEquals(StreamPhase.STREAMING, st.phase)
        assertEquals(s.sessionId, st.session?.sessionId)
        assertEquals(IngestEndpoint("10.0.2.2", 7000), st.target)
        assertNotNull(st.streamingSinceUs)
        assertEquals(listOf("addSink", "muted false", "start"), pipeline.calls)
        assertEquals(true, pipeline.lastStartWithAudio)
        assertEquals(true, pipeline.lastStartAllowSoftware)
        // SWIRL-38: encoder and sender start at 2.5 Mbit/s, capped at the streamer's maximum.
        assertEquals(2_500_000, pipeline.lastStartBitrateBps)
        assertEquals(2_500, created.startBitrateKbps)
        assertEquals(200, created.minBitrateKbps)
        assertEquals("native ceiling: the highest streamer maximum", 8_000, created.maxBitrateKbps)
    }

    @Test
    fun `bitrate targets from the sender reach the encoder, clamped`() = runTest {
        val c = controller()
        c.start(null, allowSoftware = false, withAudio = false)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        pipeline.calls.clear()
        val cb = native.callbacks!!
        cb.onBitrateTarget(3_000)
        cb.onBitrateTarget(9_000)
        assertEquals(listOf("bitrate 3000000", "bitrate 6000000"), pipeline.calls)
        assertEquals(6_000_000, pipeline.videoBitrateBps)
        c.stop()
        settle()
    }

    @Test
    fun `the secret is taken once and handed to exactly one sender`() = runTest {
        val c = controller()
        streaming(c)
        val s = api.createdSessions.single()
        assertTrue(s.isSpent)
        assertTrue("native zero-filled it", s.secret.all { it == 0.toByte() })
        assertThrows(IllegalStateException::class.java) { s.takeSecret() }
        assertArrayEquals(ByteArray(32) { (it + 1).toByte() }, native.created.single().secretCopy)
    }

    @Test
    fun `a second start while streaming is ignored`() = runTest {
        val c = controller()
        streaming(c)
        c.start(null, allowSoftware = false, withAudio = false)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(1, foreground.starts)
        assertEquals(1, api.createdSessions.size)
        assertEquals(1, native.created.size)
        assertEquals(1, pipeline.calls.count { it == "start" })
    }

    @Test
    fun `stop while the session is being created starts nothing`() = runTest {
        val c = controller()
        api.createGate = CompletableDeferred()
        c.start(null, allowSoftware = false, withAudio = true)
        runCurrent()
        assertEquals(StreamPhase.STARTING, c.state.value.phase)

        c.stop()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        api.createGate!!.complete(Unit)
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertTrue(native.created.isEmpty())
        assertTrue(pipeline.calls.isEmpty())
        assertFalse("the service may stop", c.state.value.needsForeground)
    }

    @Test
    fun `a session that arrives after stop is wiped and ended, never streamed`() = runTest {
        val c = controller()
        api.createGate = CompletableDeferred()
        api.createIgnoresCancellation = true
        c.start(null, allowSoftware = false, withAudio = true)
        runCurrent()
        c.stop()
        api.createGate!!.complete(Unit)
        settle()
        val s = api.createdSessions.single()
        assertTrue(s.isSpent)
        assertTrue(s.secret.all { it == 0.toByte() })
        assertEquals(listOf(s.sessionId), api.endCalls)
        assertTrue(native.created.isEmpty())
        assertNull(c.state.value.session)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
    }

    @Test
    fun `stop while the pipeline is starting tears down after it and ends the session`() = runTest {
        val c = controller()
        c.start(null, allowSoftware = false, withAudio = true)
        runCurrent()
        assertEquals("pipeline start queued on the control thread", 1, control.pending)
        val id = api.createdSessions.single().sessionId

        c.stop()
        assertEquals(StreamPhase.STOPPING, c.state.value.phase)
        assertTrue(c.state.value.needsForeground)
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        // The cancelled start never reached the pipeline; the teardown ran in order.
        assertEquals(listOf("removeSink", "stop"), pipeline.calls)
        assertEquals(1, native.destroyed.size)
        assertEquals(listOf(id), api.endCalls)
        assertFalse(c.state.value.needsForeground)
        assertEquals("the cancelled start never watched the cameras", listOf("stop"), availability.calls)
    }

    @Test
    fun `stop while the sender is being created ends the session only after it is destroyed`() = runTest {
        val io = QueueExecutor()
        val c = controller(createContext = io.asCoroutineDispatcher())
        c.start(null, allowSoftware = false, withAudio = true)
        runCurrent()
        assertEquals("nativeCreate queued on IO", 1, io.pending)
        val id = api.createdSessions.single().sessionId

        c.stop()
        settle() // teardown closes the uplink before nativeCreate has even run
        assertTrue("nothing to destroy yet", native.destroyed.isEmpty())
        assertTrue("the session is not ended while a sender may still appear", api.endCalls.isEmpty())
        assertEquals(StreamPhase.STOPPING, c.state.value.phase)

        var destroyedAtEnd = -1
        api.onEnd = { destroyedAtEnd = native.destroyed.size }
        io.runAll() // nativeCreate returns; the closed uplink destroys the new sender at once
        settle()
        assertEquals(1, native.created.size)
        assertEquals(1, native.destroyed.size)
        assertEquals(1, destroyedAtEnd)
        assertEquals(listOf(id), api.endCalls)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertFalse(pipeline.calls.contains("start"))
    }

    @Test
    fun `stop ends the session only after the pipeline is stopped and the uplink closed`() = runTest {
        val c = controller()
        streaming(c)
        val id = api.createdSessions.single().sessionId
        var stateAtEnd: List<String>? = null
        var destroyedAtEnd = -1
        api.onEnd = {
            stateAtEnd = pipeline.calls.toList()
            destroyedAtEnd = native.destroyed.size
        }

        c.stop()
        assertEquals("session end to the ingest at once (SWIRL-137)", 1, native.ended.size)
        runCurrent()
        assertEquals(StreamPhase.STOPPING, c.state.value.phase)
        assertTrue("teardown still queued", api.endCalls.isEmpty())
        assertTrue(native.destroyed.isEmpty())

        settle()
        assertEquals(listOf(id), api.endCalls)
        assertEquals(listOf("addSink", "muted false", "start", "removeSink", "stop"), stateAtEnd)
        assertEquals(1, destroyedAtEnd)
        assertEquals("the ended sender is the destroyed one", native.destroyed.toList(), native.ended.toList())
        val st = c.state.value
        assertEquals(StreamPhase.IDLE, st.phase)
        assertNull(st.session)
        assertNull(st.streamingSinceUs)
        assertEquals(0, st.endingSessions)
        assertFalse(st.needsForeground)
        assertTrue(logs.any { it.startsWith("stopped session $id") })
        assertEquals("camera watch from streaming to stop", listOf("start", "stop"), availability.calls)
        assertEquals(null, availability.listener)
    }

    @Test
    fun `a stream after a stopped one watches the cameras again`() = runTest {
        val c = controller()
        streaming(c)
        c.stop()
        settle()
        streaming(c)
        assertEquals(listOf("start", "stop", "start"), availability.calls)
        c.stop()
        settle()
        assertEquals(listOf("start", "stop", "start", "stop"), availability.calls)
    }

    @Test
    fun `a failing end call keeps the foreground until it goes through`() = runTest {
        val c = controller()
        streaming(c)
        api.endResults.addAll(listOf(EndSessionResult.Retryable(), EndSessionResult.Retryable(503)))
        c.stop()
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(1, c.state.value.endingSessions)
        assertTrue(c.state.value.needsForeground)
        advanceTimeBy(2_001)
        assertEquals(3, api.endCalls.size)
        assertEquals(0, c.state.value.endingSessions)
        assertFalse(c.state.value.needsForeground)
    }

    @Test
    fun `a signed-out end call is not retried and releases the foreground`() = runTest {
        val c = controller()
        streaming(c)
        api.endResults.add(EndSessionResult.AuthFailure(401))
        c.stop()
        settle()
        advanceTimeBy(60_000)
        assertEquals(1, api.endCalls.size)
        assertEquals(0, c.state.value.endingSessions)
        assertTrue(logs.any { it.contains("not signed in (HTTP 401), not retried") })
    }

    @Test
    fun `the sender failing to start stops with its error and ends the session`() = runTest {
        val c = controller()
        native.createError = IllegalStateException("cannot resolve host")
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        val st = c.state.value
        assertEquals(StreamPhase.IDLE, st.phase)
        assertTrue(st.message, st.message!!.contains("sender did not start"))
        assertFalse(pipeline.calls.contains("start"))
        assertEquals(listOf(api.createdSessions.single().sessionId), api.endCalls)
        assertEquals("never watched the cameras, stop leaves nothing behind", listOf("stop"), availability.calls)
        assertEquals(null, availability.listener)
    }

    @Test
    fun `an unused session is ended when a new one is fetched and when discarded`() = runTest {
        val c = controller()
        c.getSession()
        assertEquals(StreamPhase.GETTING_SESSION, c.state.value.phase)
        runCurrent()
        val first = api.createdSessions.single()
        assertEquals(StreamPhase.READY, c.state.value.phase)
        assertEquals(first.sessionId, c.state.value.session?.sessionId)

        c.getSession()
        runCurrent()
        val second = api.createdSessions[1]
        assertEquals(listOf(first.sessionId), api.endCalls)
        assertTrue(first.isSpent)
        assertTrue(first.secret.all { it == 0.toByte() })
        assertEquals(second.sessionId, c.state.value.session?.sessionId)

        c.discardUnusedSession()
        runCurrent()
        assertEquals(listOf(first.sessionId, second.sessionId), api.endCalls)
        assertTrue(second.isSpent)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertNull(c.state.value.session)
        assertTrue(native.created.isEmpty())
    }

    @Test
    fun `start uses the unused session without a key`() = runTest {
        val c = controller()
        c.getSession()
        runCurrent()
        c.start(null, allowSoftware = false, withAudio = false)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(1, api.createdSessions.size)
        assertEquals(api.createdSessions.single().sessionId, native.created.single().sessionIdHex)
        assertEquals(false, pipeline.lastStartWithAudio)
    }

    @Test
    fun `stop before the stream exists keeps an unused session ready`() = runTest {
        val c = controller()
        c.getSession()
        runCurrent()
        c.start(null, allowSoftware = false, withAudio = false)
        c.stop() // before the start coroutine ran
        settle()
        assertEquals(StreamPhase.READY, c.state.value.phase)
        assertTrue(native.created.isEmpty())
        assertFalse(api.createdSessions.single().isSpent)
    }

    @Test
    fun `a 426 from the session endpoint shows the server's please-update and starts nothing`() = runTest {
        val c = controller()
        api.createResult = LiveSessionResult.UpdateRequired("Please update the app.")
        c.start(null, allowSoftware = false, withAudio = false)
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals("Please update the app.", c.state.value.message)
        assertTrue(native.created.isEmpty())
    }

    @Test
    fun `a refused foreground service keeps the stream from starting`() = runTest {
        val c = controller()
        foreground.refusal = "Streaming service not allowed to start now (ForegroundServiceStartNotAllowedException)"
        c.start(null, allowSoftware = false, withAudio = false)
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(foreground.refusal, c.state.value.message)
        assertTrue(api.createdSessions.isEmpty())
    }

    @Test
    fun `the service's stop with a message stops the stream and shows it`() = runTest {
        val c = controller()
        streaming(c)
        c.stop("Streaming service could not start (SecurityException)")
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals("Streaming service could not start (SecurityException)", c.state.value.message)
        assertEquals(1, api.endCalls.size)
    }

    @Test
    fun `the preview is detached and attached only while the pipeline runs`() = runTest {
        val c = controller()
        control.direct = true
        c.setPreview(null)
        assertFalse(pipeline.calls.contains("detach"))
        control.direct = false

        streaming(c)
        control.direct = true
        c.setPreview(null)
        assertEquals("detach", pipeline.calls.last())
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
    }

    @Test
    fun `prepare reads the camera plan once`() = runTest {
        val c = controller()
        c.prepare()
        c.prepare()
        control.runAll()
        assertEquals(1, pipeline.calls.count { it == "prepare" })
        assertEquals(pipeline.plan.size, c.state.value.previewSize)
    }

    @Test
    fun `mute and unmute during a stream reach the pipeline, the state and the notification at once`() = runTest {
        val c = controller()
        streaming(c)
        native.callbacks!!.onState(1)
        runCurrent()
        assertFalse(c.state.value.micMuted)
        assertEquals(NotificationMuteAction.MUTE, notificationMuteAction(c.state.value))
        val unmutedKey = streamNotificationKey(c.state.value)
        pipeline.calls.clear()

        c.toggleMicMuted()
        assertTrue("no control-thread hop: the switch is thread-safe", pipeline.mutedNow)
        assertEquals(listOf("muted true"), pipeline.calls)
        assertTrue(c.state.value.micMuted)
        assertEquals(NotificationMuteAction.UNMUTE, notificationMuteAction(c.state.value))
        assertTrue(streamNotificationText(c.state.value), streamNotificationText(c.state.value).contains("mic muted"))
        assertTrue("posted at once, not on the 5 s tick", unmutedKey != streamNotificationKey(c.state.value))
        assertEquals("the stream itself is untouched", StreamPhase.STREAMING, c.state.value.phase)

        c.setMicMuted(true) // the notification's Mute again (stale): no change
        assertEquals(1, pipeline.calls.count { it.startsWith("muted") })

        c.setMicMuted(false)
        assertFalse(pipeline.mutedNow)
        assertFalse(c.state.value.micMuted)
        assertFalse(streamNotificationText(c.state.value).contains("muted"))
        assertTrue(logs.contains("microphone muted") && logs.contains("microphone unmuted"))
        c.stop()
        settle()
    }

    @Test
    fun `muted before start, the stream starts muted, and the mute outlives the stream`() = runTest {
        val c = controller()
        c.setMicMuted(true)
        assertNull("nothing to mute in the notification before the stream", notificationMuteAction(c.state.value))
        pipeline.mutedNow = false // as if the pipeline had been reset
        streaming(c)
        assertTrue(pipeline.mutedNow)
        assertTrue(pipeline.calls.indexOf("muted true") < pipeline.calls.indexOf("start"))
        c.stop()
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertTrue(c.state.value.micMuted)
        assertNull(notificationMuteAction(c.state.value))
    }

    @Test
    fun `the maximum bitrate is saved on the phone and read back by the next controller`() = runTest {
        val c = controller()
        assertEquals("default", 6_000, c.state.value.maxBitrateKbps)
        c.setMaxBitrate(3_000)
        assertEquals(3_000, c.state.value.maxBitrateKbps)
        assertEquals(3_000, settings.loadMaxBitrateKbps())
        c.setMaxBitrate(5_000) // not a step: ignored
        assertEquals(3_000, c.state.value.maxBitrateKbps)
        assertEquals(3_000, settings.loadMaxBitrateKbps())

        // The app restarts: a new controller over the same store.
        assertEquals(3_000, controller().state.value.maxBitrateKbps)
        settings.saveMaxBitrateKbps(12_345) // a value from an older build
        assertEquals(6_000, controller().state.value.maxBitrateKbps)
    }

    @Test
    fun `link limits are saved on the phone`() = runTest {
        val c = controller(links = LinkManager(FakeNetworkSource(), executor = { it.run() }, log = { logs += it }))
        val l = LinkLimits().with(LinkTransport.CELLULAR, 0).copy(whenAlone = WhenAlone.KEEP_LIMIT)
        c.setLinkLimits(l)
        assertEquals(l, settings.loadLinkLimits())
        assertEquals(l, c.linkLimits)
    }

    @Test
    fun `a stream starts under the saved maximum`() = runTest {
        settings.saveMaxBitrateKbps(2_000)
        val c = controller()
        streaming(c)
        assertEquals("start 2500 capped at 2000", 2_000_000, pipeline.lastStartBitrateBps)
        val created = native.created.single()
        assertEquals(2_000, created.startBitrateKbps)
        assertEquals(8_000, created.maxBitrateKbps)
        native.callbacks!!.onBitrateTarget(6_000)
        assertEquals(2_000_000, pipeline.videoBitrateBps)
        c.stop()
        settle()
    }

    @Test
    fun `changing the maximum while live changes the encoder at once, with no reconnect or restart`() = runTest {
        val c = controller()
        streaming(c)
        native.callbacks!!.onState(1)
        native.callbacks!!.onBitrateTarget(5_800) // the ingest's target
        assertEquals(5_800_000, pipeline.videoBitrateBps)
        pipeline.calls.clear()

        c.setMaxBitrate(3_000)
        assertEquals("on the main thread, at once", listOf("bitrate 3000000"), pipeline.calls)
        assertEquals(3_000, c.state.value.maxBitrateKbps)
        c.setMaxBitrate(8_000)
        assertEquals("back to the ingest's target", 5_800_000, pipeline.videoBitrateBps)
        native.callbacks!!.onBitrateTarget(7_200)
        assertEquals(7_200_000, pipeline.videoBitrateBps)

        assertTrue("no pipeline restart", pipeline.calls.none { it == "start" || it == "stop" })
        assertEquals("no new sender or session", 1, native.created.size)
        assertEquals(1, api.createdSessions.size)
        assertTrue(native.destroyed.isEmpty())
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(8_000, settings.loadMaxBitrateKbps())
        assertTrue(logs.contains("maximum video bitrate 3000 kbit/s (live)"))
        c.stop()
        settle()
    }
}
