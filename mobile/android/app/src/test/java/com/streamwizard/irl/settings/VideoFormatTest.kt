package com.streamwizard.irl.settings

import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.camera.CameraCapabilities
import com.streamwizard.irl.media.camera.CameraFixtures
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.FpsRange
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.media.encoder.EncoderDescriptor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoFormatTest {
    // The camera and encoder logic with 60 fps switched on (it is off until SWIRL-315).
    private fun support60(f: VideoFormat, e: List<EncoderDescriptor>, c: CameraCapabilities?, allowSoftware: Boolean = false) =
        videoOptionSupport(f, e, c, allowSoftware, fps60 = true)

    private fun usable60(f: VideoFormat, e: List<EncoderDescriptor>, c: CameraCapabilities?, allowSoftware: Boolean = false) =
        usableVideoFormat(f, e, c, allowSoftware, fps60 = true)

    @Test
    fun `60 fps is off until the plugin keeps up`() {
        val s = videoOptionSupport(VideoFormat(), emptyList(), null)
        assertEquals(FPS60_LATER, s.reason(VideoFrameRate.FPS60))
        assertTrue(s.supported(VideoFrameRate.FPS30))
        assertEquals(VideoFrameRate.FPS30, usableVideoFormat(VideoFormat(frameRate = VideoFrameRate.FPS60), emptyList(), null).frameRate)
    }

    private class Enc(
        override val codec: VideoCodec,
        val maxHeight: Int = 1080,
        val maxFps: Int = 60,
        override val isHardware: Boolean = true,
        override val isAlias: Boolean = false,
    ) : EncoderDescriptor {
        override val name = "enc.${codec.name}"
        override val supportsCbr = true
        override val profiles = emptySet<Int>()
        override val supportsLowLatency = false

        override fun supports(width: Int, height: Int, frameRate: Int) = height <= maxHeight && frameRate <= maxFps
    }

    private val both = listOf(Enc(VideoCodec.HEVC), Enc(VideoCodec.H264))
    private val camera = CameraFixtures.caps(
        "0",
        Facing.BACK,
        sizes = listOf(VideoSize(1920, 1080), VideoSize(1280, 720)),
        fps = listOf(FpsRange(15, 30), FpsRange(30, 30), FpsRange(60, 60)),
    )

    @Test
    fun `defaults are 1080p30 auto, and unknown stored values give the default`() {
        assertEquals(VideoFormat(VideoResolution.P1080, VideoFrameRate.FPS30, CodecPreference.AUTO), VideoFormat())
        assertEquals(VideoFormat(), VideoFormat.fromStored(null, null, null))
        assertEquals(VideoFormat(), VideoFormat.fromStored("P2160", "FPS120", "AV1"))
        assertEquals(
            VideoFormat(VideoResolution.P720, VideoFrameRate.FPS30, CodecPreference.HEVC),
            VideoFormat.fromStored("P720", "FPS60", "HEVC"),
        )
    }

    @Test
    fun `the in-memory store keeps the format`() {
        val s = InMemoryStreamSettings()
        assertEquals(VideoFormat(), s.loadVideoFormat())
        val f = VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.H264)
        s.saveVideoFormat(f)
        assertEquals(f, s.loadVideoFormat())
    }

    @Test
    fun `everything is supported on a phone that can do it all`() {
        val s = support60(VideoFormat(), both, camera)
        (VideoResolution.entries + VideoFrameRate.entries + CodecPreference.entries).forEach { assertTrue("$it", s.supported(it)) }
    }

    @Test
    fun `a camera without 60 fps hides 60 fps and says why`() {
        val s = support60(VideoFormat(), both, camera.copy(fpsRanges = listOf(FpsRange(15, 30), FpsRange(30, 30))))
        assertEquals("The camera has no fixed 60 fps mode.", s.reason(VideoFrameRate.FPS60))
        assertFalse(s.offered(VideoFrameRate.FPS60))
        assertNull(s.reason(VideoFrameRate.FPS30))
        assertTrue(s.offered(VideoFrameRate.FPS30))
    }

    @Test
    fun `60 fps is offered only for a fixed 60 range, not one that only reaches 60`() {
        for (ranges in listOf(listOf(FpsRange(30, 30), FpsRange(15, 60)), listOf(FpsRange(30, 30), FpsRange(30, 60)))) {
            val s = support60(VideoFormat(), both, camera.copy(fpsRanges = ranges))
            assertFalse("$ranges", s.offered(VideoFrameRate.FPS60))
            assertFalse("$ranges", s.supported(VideoFrameRate.FPS60))
        }
        val fixed = support60(VideoFormat(), both, camera.copy(fpsRanges = listOf(FpsRange(30, 30), FpsRange(60, 60))))
        assertTrue(fixed.offered(VideoFrameRate.FPS60))
        assertTrue(fixed.supported(VideoFrameRate.FPS60))
    }

    @Test
    fun `while 60 fps is switched off it shows greyed where the camera has it and hides where it does not`() {
        val has = videoOptionSupport(VideoFormat(), both, camera)
        assertTrue(has.offered(VideoFrameRate.FPS60))
        assertEquals(FPS60_LATER, has.reason(VideoFrameRate.FPS60))
        val hasNot = videoOptionSupport(VideoFormat(), both, camera.copy(fpsRanges = listOf(FpsRange(30, 30))))
        assertFalse(hasNot.offered(VideoFrameRate.FPS60))
        // Phone not read yet: nothing hidden.
        assertTrue(videoOptionSupport(VideoFormat(), emptyList(), null).offered(VideoFrameRate.FPS60))
    }

    @Test
    fun `the device check uses the start camera, else the back main camera`() {
        val front = camera.copy(cameraId = "1", fpsRanges = listOf(FpsRange(30, 30)))
        val device = VideoDevice(both, backMain = camera, cameras = mapOf("0" to camera, "1" to front))
        assertEquals(front, device.capsFor("1"))
        assertEquals(camera, device.capsFor(null))
        assertEquals(camera, device.capsFor("9"))
        assertFalse(support60(VideoFormat(), both, device.capsFor("1")).offered(VideoFrameRate.FPS60))
        assertTrue(support60(VideoFormat(), both, device.capsFor("0")).offered(VideoFrameRate.FPS60))
    }

    @Test
    fun `a camera without the size greys out that resolution`() {
        val s = support60(VideoFormat(), both, camera.copy(outputSizes = listOf(VideoSize(1920, 1080))))
        assertEquals("The camera has no 1280x720.", s.reason(VideoResolution.P720))
    }

    @Test
    fun `encoder limits are checked with the other two choices, hardware only`() {
        val encoders = listOf(
            Enc(VideoCodec.HEVC),
            Enc(VideoCodec.H264, maxFps = 30),
            Enc(VideoCodec.H264, isHardware = false),
            Enc(VideoCodec.H264, isAlias = true),
        )
        val at60 = support60(VideoFormat(frameRate = VideoFrameRate.FPS60), encoders, camera)
        assertEquals("No hardware H.264 encoder for 1080p60.", at60.reason(CodecPreference.H264))
        assertTrue(at60.supported(CodecPreference.AUTO))
        val h264 = support60(VideoFormat(codec = CodecPreference.H264), encoders, camera)
        assertEquals("No hardware H.264 encoder for 1080p60.", h264.reason(VideoFrameRate.FPS60))
        val noHevc = support60(VideoFormat(), listOf(Enc(VideoCodec.H264)), null)
        assertEquals("No hardware HEVC encoder for 1080p30.", noHevc.reason(CodecPreference.HEVC))
    }

    @Test
    fun `an unsupported saved choice falls back to its default`() {
        val noSixty = camera.copy(fpsRanges = listOf(FpsRange(30, 30)))
        val wanted = VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.HEVC)
        assertEquals(VideoFormat(VideoResolution.P720, VideoFrameRate.FPS30, CodecPreference.HEVC), usable60(wanted, both, noSixty))
        assertEquals(wanted, usable60(wanted, both, camera))
        assertEquals(
            VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.AUTO),
            usable60(wanted, listOf(Enc(VideoCodec.H264)), camera),
        )
    }

    @Test
    fun `a fallback that breaks an earlier choice gives the default format`() {
        // HEVC only up to 720p: saved 720p60 HEVC, but the start lens has no 1280x720.
        val encoders = listOf(Enc(VideoCodec.HEVC, maxHeight = 720), Enc(VideoCodec.H264))
        val no720 = camera.copy(outputSizes = listOf(VideoSize(1920, 1080)))
        val wanted = VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.HEVC)
        assertEquals(VideoFormat(), usable60(wanted, encoders, no720))
        // Even a flagged default is returned: the encoder choice then reports.
        assertEquals(VideoFormat(), usable60(wanted, listOf(Enc(VideoCodec.H264, maxHeight = 720)), no720))
    }

    @Test
    fun `no hardware encoder skips the encoder checks, software counts when allowed`() {
        val sw = listOf(Enc(VideoCodec.H264, maxFps = 30, isHardware = false))
        val noHw = support60(VideoFormat(frameRate = VideoFrameRate.FPS60), sw, camera)
        (VideoResolution.entries + VideoFrameRate.entries + CodecPreference.entries).forEach { assertTrue("$it", noHw.supported(it)) }
        val wanted = VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.H264)
        assertEquals(wanted, usable60(wanted, emptyList(), camera))
        // allowSoftware (the rig emulator): the software encoder is checked, and it cannot do 60 fps.
        assertEquals(
            "No hardware H.264 encoder for 720p60.",
            support60(wanted, sw, camera, allowSoftware = true).reason(CodecPreference.H264),
        )
        assertEquals(wanted.copy(codec = CodecPreference.AUTO, frameRate = VideoFrameRate.FPS30), usable60(wanted, sw, camera, allowSoftware = true))
    }
}
