package com.streamwizard.irl.stream

import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.VideoFrameRate
import com.streamwizard.irl.settings.VideoResolution
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** The video format setting (SWIRL-117): saved, and handed to the pipeline only at a start. */
class StreamVideoFormatTest {
    private val pipeline = FakePipeline()
    private val control = QueueExecutor()
    private val settings = InMemoryStreamSettings()

    private fun TestScope.controller() = StreamController(
        settings = settings,
        pipeline = pipeline,
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = {},
        cameraAvailability = FakeCameraAvailability(),
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    @Test
    fun `the format is saved, read back, and used from the next start only`() = runTest {
        val c = controller()
        assertEquals(VideoFormat(), c.state.value.videoFormat)
        val p720 = VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.H264)
        c.setVideoFormat(p720)
        assertEquals(p720, settings.loadVideoFormat())
        assertEquals("the app restarts", p720, controller().state.value.videoFormat)

        c.prepare()
        settle()
        assertEquals("prepare plans with it", p720, pipeline.lastVideoFormat)
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(p720, pipeline.lastVideoFormat)

        c.setVideoFormat(VideoFormat())
        settle()
        assertEquals("a running stream keeps its format", p720, pipeline.lastVideoFormat)
        c.stop()
        settle()
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals("the next start", VideoFormat(), pipeline.lastVideoFormat)
        c.stop()
        settle()
    }
}
