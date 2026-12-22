package com.streamwizard.irl.stream

import com.streamwizard.irl.media.VideoFault
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SWIRL-123 in [StreamController]: the media watchdog on the refresh tick, restarts on the control
 * thread, and the status line (screen and notification) that never says "connected" while no
 * fresh media goes out. [FakePipeline] plays the frames: while a half "works", each 100 ms step
 * stamps a new frame time in its [MediaHealthSample].
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamMediaFailureTest : StreamMediaFailureTestFixture() {

    @Test
    fun `frozen video shows within 2 s, is never "connected", restarts with a keyframe and recovers`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        pipeline.calls.clear()

        videoWorks = false
        val ms = until { it.media.video is PartHealth.Failed }
        assertTrue("shown after $ms ms", ms <= 2_000)
        val text = streamNotificationText(c.state.value)
        assertTrue(text, text.startsWith("no video: the camera stopped sending frames, restarting · "))
        assertFalse("never connected while frozen", text.contains("connected"))
        assertTrue(streamStatusIsProblem(c.state.value))
        val keyBefore = streamNotificationKey(c.state.value)

        // The restart brings the camera back (cameraFree).
        until { it.media.video == PartHealth.Ok }
        assertEquals(listOf("restartVideo", "keyframe"), pipeline.calls.filter { it == "restartVideo" || it == "keyframe" || it == "restartAudio" })
        assertEquals(1, c.state.value.videoRestarts)
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · "))
        assertTrue("posted at once on the change", keyBefore != streamNotificationKey(c.state.value))
        assertTrue(logs.any { it == "video failed: the camera stopped sending frames" })
        assertTrue(logs.contains("restarting video (attempt 1)"))
        assertTrue(logs.contains("video back"))
        assertEquals("one sender, no session switch", 1, native.created.size)
        c.stop()
        settle()
    }

    @Test
    fun `a flip that recreates the encoder is no failure - no restart, same session, mute kept`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        c.setMicMuted(true)
        settle()
        pipeline.calls.clear()
        val sessions = api.createdSessions.size
        mediaSeen.clear()

        // Slower than the S24's 461 ms reopen: 400 ms to stop, 900 ms to the first new frame.
        flipWithNewEncoder(stopMs = 400, firstFrameAfterMs = 900)
        advance(2_000)
        // A camera that takes 1.5 s to close: past the 1 s stall window of the old run, which is
        // why the old run is marked as switching too.
        flipWithNewEncoder(stopMs = 1_500, firstFrameAfterMs = 900)
        advance(2_000)
        assertEquals(77, mediaSeen.size)
        assertTrue("never \"no video\": $mediaSeen", mediaSeen.all { it.video == PartHealth.Ok })
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · "))
        assertTrue("no watchdog restart", pipeline.calls.none { it.startsWith("restart") })
        assertEquals(0, c.state.value.videoRestarts)
        assertEquals("same sender", 1, native.created.size)
        assertEquals("same session", sessions, api.createdSessions.size)
        assertTrue("the mute is untouched", c.state.value.micMuted && pipeline.mutedNow)
        assertTrue(pipeline.calls.none { it.startsWith("muted") })
        c.stop()
        settle()
    }

    @Test
    fun `a flip whose new camera never delivers fails after the grace and is restarted`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        cameraFree = true
        pipeline.calls.clear()
        flipWithNewEncoder(stopMs = 300, firstFrameAfterMs = 0)
        videoWorks = false // the new camera hangs
        val ms = until { it.media.video is PartHealth.Failed }
        assertTrue("not before the 3 s grace of the new run: $ms ms", ms > 2_900)
        until { it.media.video == PartHealth.Ok } // the restart brings it back
        assertEquals(1, c.state.value.videoRestarts)
        c.stop()
        settle()
    }

    @Test
    fun `a camera taken by another app shows its reason and keeps retrying with backoff`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        videoWorks = false
        pipeline.health = pipeline.health.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected (in use by another app?)", nowUs()))
        val ms = until { it.media.video is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 1_000)
        assertTrue(streamNotificationText(c.state.value).startsWith("no video: camera disconnected (in use by another app?), restarting"))

        // Each restart fails at once while the other app holds the camera.
        pipeline.onRestartVideo = {
            val now = nowUs()
            pipeline.health = pipeline.health.copy(videoRunStartedUs = now, videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera error 4", now))
        }
        until { (it.media.video as? PartHealth.Failed)?.failedAttempts == 2 }
        val text = streamNotificationText(c.state.value)
        assertTrue(text, text.startsWith("no video: camera error 4; restart failed (2×), retrying"))

        // The other app lets go: the next restart works.
        pipeline.onRestartVideo = {
            pipeline.health = pipeline.health.copy(videoRunStartedUs = nowUs(), videoFault = null)
            videoWorks = true
        }
        until(limitMs = 15_000) { it.media.video == PartHealth.Ok }
        assertTrue(c.state.value.videoRestarts >= 3)
        c.stop()
        settle()
    }

    @Test
    fun `a failed microphone restarts audio only and the line says so meanwhile`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        c.setMicMuted(true)
        pipeline.calls.clear()
        audioWorks = false
        pipeline.health = pipeline.health.copy(audioError = "Microphone could not start (in use by another app?)")
        until { it.media.audio is PartHealth.Failed }
        assertEquals(
            "connected · no audio: microphone failed (microphone could not start (in use by another app?)), restarting · mic muted",
            streamNotificationText(c.state.value).substringBeforeLast(" · "),
        )
        until { it.media.audio == PartHealth.Ok } // the restart fixes it (micFree)
        assertEquals(listOf("restartAudio"), pipeline.calls.filter { it.startsWith("restart") })
        assertEquals(1, c.state.value.audioRestarts)
        assertTrue("the mute survives the restart", c.state.value.micMuted)
        assertTrue("an audio failure leaves the video lane alone", laneSeen.all { it } && videoLane())
        c.stop()
        settle()
    }

    @Test
    fun `a call taking the microphone is shown and not restarted`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        pipeline.health = pipeline.health.copy(inCall = true)
        advance(1_000)
        assertEquals(PartHealth.Taken("mic in use by a call"), c.state.value.media.audio)
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · mic in use by a call · "))
        advance(10_000)
        assertTrue(pipeline.calls.none { it.startsWith("restart") })
        pipeline.health = pipeline.health.copy(inCall = false)
        advance(1_000)
        assertEquals(PartHealth.Ok, c.state.value.media.audio)
        c.stop()
        settle()
    }

    @Test
    fun `a video failure outranks session recovery on the status line`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        native.callbacks!!.onState(2) // and the ingest stops answering
        advance(600)
        assertTrue(streamNotificationText(c.state.value).startsWith("no video: "))
        c.stop()
        settle()
    }

    @Test
    fun `no restart runs after stop and the health is cleared`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        c.stop()
        settle()
        advance(20_000)
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(MediaHealth.OK, c.state.value.media)
        val restarts = pipeline.calls.count { it == "restartVideo" }
        assertTrue("at most the one already asked for before stop: $restarts", restarts <= 1)
        assertTrue("teardown last", pipeline.calls.last() == "stop")
    }
}
