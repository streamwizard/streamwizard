package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.VideoFault
import com.streamwizard.irl.media.audio.InMemoryMicChoiceSettings
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.settings.InMemoryAudioBitrate
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pre-live camera and microphone (SWIRL-318): the warm pipeline, going live on it, and back. */
class StreamControllerPreviewTest {
    private val pipeline = FakePipeline()
    private val micChoices = InMemoryMicChoiceSettings()
    private val control = QueueExecutor()
    private val foreground = FakeForeground()
    private var hookStarts = 0
    private var hookEnds = 0
    private var keyframesAtHook: Int? = null
    private val audioBitrate = InMemoryAudioBitrate()

    /** A run that delivers video and audio now (the test clock stays at 0). */
    private val delivering = MediaHealthSample(
        videoRunStartedUs = 0, lastVideoFrameUs = 0, audioWanted = true, audioRunStartedUs = 0, lastAudioFrameUs = 0,
    )

    init {
        pipeline.health = delivering
    }

    private fun TestScope.controller() = StreamController(
        pipeline = pipeline,
        api = FakeSessionApi(),
        foreground = foreground,
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = {},
        cameraAvailability = FakeCameraAvailability(),
        onPipelineStarted = {
            hookStarts++
            keyframesAtHook = pipeline.calls.count { it == "keyframe" }
        },
        onLiveEnded = { hookEnds++ },
        audioBitrate = audioBitrate,
        micChoices = micChoices,
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    private fun starts() = pipeline.calls.count { it == "start" }

    private fun TestScope.goLive(c: StreamController, withAudio: Boolean = true) {
        c.start(null, allowSoftware = false, withAudio = withAudio)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
    }

    @Test
    fun `the preview runs camera and mic without a sink or the foreground service, once`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        assertEquals(listOf("muted false", "start"), pipeline.calls)
        assertTrue(pipeline.sinks.isEmpty())
        assertEquals(true, pipeline.lastStartWithAudio)
        assertEquals(false, pipeline.lastStartAllowSoftware)
        assertEquals("the live start bitrate", 2_500_000, pipeline.lastStartBitrateBps)
        assertEquals(0, foreground.starts)
        assertEquals("no phone recording before live", 0, hookStarts)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)

        c.startPreview(withAudio = true)
        settle()
        assertEquals("shown again: the same run", 1, starts())
        c.startPreview(withAudio = false)
        settle()
        assertEquals("another microphone choice restarts", 2, starts())
        assertEquals(false, pipeline.lastStartWithAudio)
        c.stopPreview()
    }

    @Test
    fun `a new mic choice before live restarts the run, so going live uses that mic`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        micChoices.choice = MicChoice.entries.first { it != micChoices.choice }
        c.startPreview(withAudio = true)
        settle()
        assertEquals("the picker's restart", 2, starts())
        goLive(c)
        assertEquals("live on that run", 2, starts())
        c.stop()
        settle()
    }

    @Test
    fun `going live adds the sink to the running camera, Stop goes back to the preview`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        pipeline.calls.clear()

        goLive(c)
        assertEquals("no second camera open", 0, starts())
        assertEquals(listOf("addSink", "bitrate 2500000", "encoding true", "keyframe"), pipeline.calls.take(4))
        assertEquals("the phone recording hook runs before the keyframe", 0, keyframesAtHook)
        assertEquals(1, pipeline.sinks.size)
        assertEquals(1, hookStarts)

        pipeline.calls.clear()
        c.stop()
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertTrue(pipeline.sinks.isEmpty())
        assertFalse("the preview keeps the camera", pipeline.calls.contains("stop"))
        assertEquals("the phone recording ends with the stream", 1, hookEnds)

        goLive(c)
        assertEquals("live again on the same run", 0, starts())
        c.stop()
        settle()
        c.stopPreview()
        settle()
        assertEquals("off once the screen is left", 1, pipeline.calls.count { it == "stop" })
    }

    @Test
    fun `the video encoder idles before live, is fed while live and idles again after Stop (SWIRL-373)`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        assertEquals(listOf("muted false", "start"), pipeline.calls)
        assertEquals("the pre-live run starts idle", false, pipeline.lastStartEncode)
        pipeline.calls.clear()

        goLive(c)
        assertEquals(
            "fed on the same run, before the hook's keyframe",
            listOf("addSink", "bitrate 2500000", "encoding true", "keyframe"),
            pipeline.calls.take(4),
        )
        assertEquals("no second camera open", 0, starts())

        pipeline.calls.clear()
        c.stop()
        settle()
        assertEquals("back to the preview alone", listOf("removeSink", "encoding false"), pipeline.calls.take(2))
        pipeline.calls.clear()
        c.stopPreview()
        settle()
        assertEquals(listOf("stop"), pipeline.calls)
    }

    @Test
    fun `a live start on a new run encodes from the start, with the start (SWIRL-373)`() = runTest {
        val c = controller()
        goLive(c)
        assertEquals(listOf("addSink", "muted false", "start"), pipeline.calls)
        assertEquals(true, pipeline.lastStartEncode)
    }

    @Test
    fun `another way of going live on a pre-live run - the flag comes with the start, no separate switch (SWIRL-373)`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        pipeline.calls.clear()
        c.start(null, allowSoftware = true, withAudio = true)
        settle()
        assertEquals("no encoding switch on the old run before its stop", listOf("addSink", "muted false", "start"), pipeline.calls)
        assertEquals(true, pipeline.lastStartEncode)
        c.stop()
        c.stopPreview()
        settle()
    }

    @Test
    fun `leaving the screen releases camera and mic pre-live, not while live`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        c.stopPreview()
        settle()
        assertEquals(listOf("muted false", "start", "stop"), pipeline.calls)

        // Back on the screen and live; then away from it: the stream keeps the camera.
        c.startPreview(withAudio = true)
        settle()
        goLive(c)
        pipeline.calls.clear()
        c.stopPreview()
        settle()
        assertTrue(pipeline.calls.isEmpty())
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)

        c.stop()
        settle()
        assertEquals("nobody wants a preview: off with the stream", listOf("removeSink", "stop"), pipeline.calls)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
    }

    @Test
    fun `a start made another way opens its own run`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        pipeline.calls.clear()
        c.start(null, allowSoftware = true, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(listOf("addSink", "muted false", "start"), pipeline.calls)
        assertEquals(true, pipeline.lastStartAllowSoftware)
        c.stop()
        c.stopPreview()
        settle()
    }

    @Test
    fun `the Stream test path without a preview is unchanged`() = runTest {
        val c = controller()
        goLive(c)
        assertEquals(listOf("addSink", "muted false", "start"), pipeline.calls)
        pipeline.calls.clear()
        c.stop()
        settle()
        assertEquals(listOf("removeSink", "stop"), pipeline.calls)
        assertEquals(1, hookStarts)
        assertEquals(1, hookEnds)
    }

    @Test
    fun `leaving the screen while starting - the stream starts on its own run and nothing stays behind`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        c.start(null, allowSoftware = false, withAudio = true)
        assertEquals(StreamPhase.STARTING, c.state.value.phase)
        c.stopPreview()
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(listOf("muted false", "start", "stop", "addSink", "muted false", "start"), pipeline.calls)
        assertEquals(1, pipeline.sinks.size)

        pipeline.calls.clear()
        c.stop()
        settle()
        assertEquals(listOf("removeSink", "stop"), pipeline.calls)
        assertTrue(pipeline.sinks.isEmpty())
        assertFalse("no refresh left running", c.refreshJob?.isActive == true)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
    }

    @Test
    fun `a kept run that lost the camera behind another screen restarts when shown again (SWIRL-402)`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        pipeline.health = delivering.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected", 0))
        c.startPreview(withAudio = true)
        settle()
        assertEquals("a fresh run, not the broken one", 2, starts())
        c.stopPreview()
        settle()
    }

    @Test
    fun `a warm run that stopped delivering is not reused`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        pipeline.health = delivering.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera device error", 0))
        goLive(c)
        assertEquals("a fresh start for the stream", 2, starts())
        c.stop()
        c.stopPreview()
        settle()
    }

    @Test
    fun `an audio bitrate changed while live gives the next go live a fresh run`() = runTest {
        val c = controller()
        c.startPreview(withAudio = true)
        settle()
        goLive(c)
        audioBitrate.saveKbps(96) // Settings while live; back on the screen keeps the stream's run
        c.startPreview(withAudio = true)
        c.stop()
        settle()
        assertEquals("Stop keeps the camera for the preview", 1, starts())
        goLive(c)
        assertEquals("the new AAC bitrate needs a new run", 2, starts())
        c.stop()
        c.stopPreview()
        settle()
    }

    @Test
    fun `usable run - fresh frames or start grace, no fault`() {
        val us = 1_000_000L
        assertTrue(usableRun(delivering, 500_000, withAudio = true))
        assertFalse("video stalled", usableRun(delivering.copy(lastAudioFrameUs = 2 * us), 2 * us, withAudio = true))
        assertTrue("still opening", usableRun(MediaHealthSample(videoRunStartedUs = 0), 2 * us, withAudio = false))
        assertFalse("never opened", usableRun(MediaHealthSample(videoRunStartedUs = 0), 4 * us, withAudio = false))
        assertFalse("mic failed", usableRun(delivering.copy(audioError = "AudioRecord failed"), 0, withAudio = true))
        assertTrue("mic not part of the run", usableRun(delivering.copy(audioError = "AudioRecord failed"), 0, withAudio = false))
        assertFalse("not started", usableRun(MediaHealthSample(), 0, withAudio = false))
    }
}
