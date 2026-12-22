package com.streamwizard.irl.stream

import com.streamwizard.irl.media.VideoFault
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-168 in [StreamController]: the camera becoming available again restarts video. */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamMediaFailureCameraTest : StreamMediaFailureTestFixture() {

    /**
     * Another app takes the camera: it disconnects, and every restart fails at once with camera
     * error 2, until two restarts have failed (the next one is 2 s or more away).
     */
    private fun TestScope.cameraTaken(c: StreamController) {
        connected(c)
        videoWorks = false
        pipeline.health = pipeline.health.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected (in use by another app?)", nowUs()))
        pipeline.onRestartVideo = {
            val now = nowUs()
            pipeline.health = pipeline.health.copy(videoRunStartedUs = now, videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera error 2", now))
        }
        until { (it.media.video as? PartHealth.Failed)?.failedAttempts == 2 }
        pipeline.calls.clear()
        logs.clear()
    }

    /** The other app lets go: the next restart works. */
    private fun TestScope.cameraFreed() {
        pipeline.onRestartVideo = {
            pipeline.health = pipeline.health.copy(videoRunStartedUs = nowUs(), videoFault = null)
            videoWorks = true
        }
    }

    @Test
    fun `the wanted camera becoming available restarts video at once and logs it`() = runTest {
        val c = controller().also { current = it }
        cameraTaken(c)
        cameraFreed()
        val at = testScheduler.currentTime
        availability.report("0")
        settle()
        assertEquals("no time passed", at, testScheduler.currentTime)
        assertEquals(listOf("restartVideo", "keyframe"), pipeline.calls.filter { it == "restartVideo" || it == "keyframe" })
        assertEquals(
            listOf("camera available again, restarting video now", "restarting video (attempt 3)", "capture order: audio waits for video again"),
            logs.toList(),
        )
        assertEquals(3, c.state.value.videoRestarts)
        val ms = until { it.media.video == PartHealth.Ok }
        assertTrue("back after $ms ms", ms <= 1_000)
        assertTrue(logs.contains("video back"))
        assertEquals("no other restart", 1, pipeline.calls.count { it == "restartVideo" })
        c.stop()
        settle()
    }

    @Test
    fun `another camera becoming available does nothing`() = runTest {
        val c = controller().also { current = it }
        cameraTaken(c)
        cameraFreed()
        availability.report("1")
        settle()
        advance(300)
        assertTrue(pipeline.calls.none { it.startsWith("restart") })
        assertTrue(logs.none { it.startsWith("camera available") })
        assertTrue(c.state.value.media.video is PartHealth.Failed)
        c.stop()
        settle()
    }

    @Test
    fun `after a camera switch the new camera is the one that counts`() = runTest {
        val c = controller().also { current = it }
        cameraTaken(c)
        cameraFreed()
        pipeline.videoCameraId = "1" // the streamer flipped to the front camera
        availability.report("0")
        settle()
        assertTrue("the old camera no longer counts", pipeline.calls.none { it.startsWith("restart") })
        availability.report("1")
        settle()
        assertEquals(1, pipeline.calls.count { it == "restartVideo" })
        assertTrue(logs.contains("camera available again, restarting video now"))
        until { it.media.video == PartHealth.Ok }
        c.stop()
        settle()
    }

    @Test
    fun `without the report the restart keeps its backoff`() = runTest {
        val c = controller().also { current = it }
        cameraTaken(c)
        cameraFreed()
        advance(1_000)
        assertTrue("not before the backoff", pipeline.calls.none { it.startsWith("restart") })
        until { it.media.video == PartHealth.Ok }
        assertTrue(logs.none { it.startsWith("camera available") })
        c.stop()
        settle()
    }

    @Test
    fun `the camera watch runs from streaming to stop, and the reports of free cameras at its start do nothing`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        assertEquals(listOf("start"), availability.calls)
        pipeline.calls.clear()
        // Android reports every free camera right after the registration; video is healthy.
        availability.report("0")
        availability.report("1")
        settle()
        advance(2_000)
        assertTrue(pipeline.calls.none { it.startsWith("restart") })
        assertTrue(logs.none { it.startsWith("camera available") })

        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        c.stop()
        settle()
        assertEquals(listOf("start", "stop"), availability.calls)
        // A report Android had queued before the unregistration is dropped.
        pipeline.calls.clear()
        availability.lastListener!!.invoke("0")
        settle()
        assertTrue(pipeline.calls.none { it.startsWith("restart") })
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
    }
}
