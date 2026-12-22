package com.streamwizard.irl.stream

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoFault
import com.streamwizard.irl.net.ProtocolSink
import java.nio.ByteBuffer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-169 in [StreamController]: no audio held for a video half that is known failed. */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamMediaFailureLaneTest : StreamMediaFailureTestFixture() {

    private fun audioFrame(ts: Long) = EncodedFrame(FrameType.AUDIO, AudioCodec.AAC_LC, ts, ByteBuffer.wrap(byteArrayOf(1)))

    /** Whether an audio frame captured now goes to the sender at once (not held for video). */
    private fun TestScope.audioGoesOutAtOnce(): Boolean {
        val ts = nowUs() + 1 // apart from anything pushed before
        sinkNow().onFrame(audioFrame(ts))
        return native.sent.any { it.captureTsUs == ts && it.frameType == FrameType.AUDIO.wireValue }
    }

    private fun mediaLogs() = logs.filter { it.startsWith("video") || it.startsWith("restarting") || it.startsWith("capture order") }

    @Test
    fun `failed video stops audio waiting for it, a restart makes it wait again before it runs, video back keeps that`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        assertTrue("a healthy stream", laneSeen.isNotEmpty() && laneSeen.all { it })
        assertFalse("audio waits for video", audioGoesOutAtOnce())
        val laneInRestart = mutableListOf<Boolean>()
        val fix = pipeline.onRestartVideo
        pipeline.onRestartVideo = {
            laneInRestart += videoLane()
            fix()
        }
        logs.clear()

        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        assertFalse("inactive at the failure", videoLane())
        assertEquals(listOf("video failed: the camera stopped sending frames", "capture order: audio no longer waits for video"), mediaLogs())
        assertTrue(audioGoesOutAtOnce())

        until { it.media.video == PartHealth.Ok }
        assertEquals("active before restartVideo ran", listOf(true), laneInRestart)
        assertTrue(videoLane())
        assertEquals(
            listOf(
                "video failed: the camera stopped sending frames",
                "capture order: audio no longer waits for video",
                "restarting video (attempt 1)",
                "capture order: audio waits for video again",
                "video back",
            ),
            mediaLogs(),
        )
        laneSeen.clear()
        advance(5_000)
        assertTrue(laneSeen.all { it })
        assertEquals(0, sinkNow().snapshot().lateFrames)
        c.stop()
        settle()
    }

    /**
     * As on the phone (`Dispatchers.Main.immediate`): the restart coroutine reaches the control
     * thread before the media tick that asked for it is over. Here the control thread even runs
     * restartVideo inline; the lane must already be active then.
     */
    @Test
    fun `the lane is active before restartVideo also when the restart runs at once`() = runTest {
        val c = controller(CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler))).also { current = it }
        connected(c)
        val laneInRestart = mutableListOf<Boolean>()
        val fix = pipeline.onRestartVideo
        pipeline.onRestartVideo = {
            laneInRestart += videoLane()
            fix()
        }
        control.direct = true
        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        assertFalse(videoLane())
        until { it.media.video == PartHealth.Ok }
        assertEquals(listOf(true), laneInRestart)
        control.direct = false
        c.stop()
        settle()
    }

    @Test
    fun `a restart that fails stops audio waiting again at the failure, the next restart makes it wait before it runs`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        videoWorks = false
        pipeline.health = pipeline.health.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected (in use by another app?)", nowUs()))
        val laneInRestart = mutableListOf<Boolean>()
        pipeline.onRestartVideo = {
            laneInRestart += videoLane()
            val now = nowUs()
            pipeline.health = pipeline.health.copy(videoRunStartedUs = now, videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera error 2", now))
        }
        until { it.media.video is PartHealth.Failed }
        assertFalse(videoLane())

        // Restart 1 runs (lane active), its run fails: inactive again, also while the status
        // says "restart failed" until the next restart.
        until { c.state.value.videoRestarts == 1 }
        assertTrue("active from the restart on", videoLane())
        val restartAt = nowUs()
        until { (it.media.video as? PartHealth.Failed)?.failedAttempts == 1 }
        assertFalse("inactive at the failed run", videoLane())
        assertTrue("within a tick of the 250 ms fault confirmation", nowUs() - restartAt <= 1_000_000)
        assertTrue(audioGoesOutAtOnce())
        until { (it.media.video as? PartHealth.Failed)?.failedAttempts == 2 }
        assertFalse(videoLane())
        assertEquals("each restart found the lane active", listOf(true, true), laneInRestart)
        assertEquals(
            listOf(
                "capture order: audio no longer waits for video", "capture order: audio waits for video again",
                "capture order: audio no longer waits for video", "capture order: audio waits for video again",
                "capture order: audio no longer waits for video",
            ),
            logs.filter { it.startsWith("capture order") },
        )
        c.stop()
        settle()
    }

    @Test
    fun `a camera switch is no failure and leaves the lane active`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        laneSeen.clear()
        flipWithNewEncoder(stopMs = 400, firstFrameAfterMs = 900)
        advance(2_000)
        flipWithNewEncoder(stopMs = 1_500, firstFrameAfterMs = 900)
        advance(2_000)
        assertTrue(laneSeen.size > 50 && laneSeen.all { it })
        assertTrue(logs.none { it.startsWith("capture order") })
        c.stop()
        settle()
    }

    @Test
    fun `stop and the next stream start with the lane active`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        cameraFree = false
        videoWorks = false
        until { it.media.video is PartHealth.Failed }
        assertFalse(videoLane())
        val first = sinkNow()
        c.stop()
        settle()
        assertTrue(pipeline.sinks.isEmpty())

        cameraFree = true
        videoWorks = true
        logs.clear()
        connected(c)
        assertTrue("a new sink", sinkNow() !== first)
        assertTrue(videoLane())
        assertFalse(audioGoesOutAtOnce())
        assertTrue(logs.none { it.startsWith("capture order") })
        c.stop()
        settle()
    }

    @Test
    fun `a session switch while video is failed gives the new sink the inactive lane`() = runTest {
        val c = controller().also { current = it }
        connected(c)
        videoWorks = false
        // Never restarted: no usable encoder.
        pipeline.health = pipeline.health.copy(videoFault = VideoFault(VideoFault.Kind.NO_ENCODER, "No usable video encoder", nowUs()))
        until { it.media.video is PartHealth.Failed }
        assertFalse(videoLane())
        val old = sinkNow()

        native.callbacks!!.onState(2) // the ingest refuses: new session
        until { it.sessionSwitches == 1 && pipeline.sinks.filterIsInstance<ProtocolSink>().singleOrNull().let { s -> s != null && s !== old } }
        assertFalse(videoLane())
        assertTrue(audioGoesOutAtOnce())
        assertEquals(0, pipeline.calls.count { it == "restartVideo" })
        c.stop()
        settle()
    }
}
