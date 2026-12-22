package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.VideoCodec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EncoderSelectionTest {

    private data class Fake(
        override val name: String,
        override val codec: VideoCodec,
        override val isHardware: Boolean = true,
        override val isAlias: Boolean = false,
        override val supportsCbr: Boolean = true,
        override val profiles: Set<Int> = emptySet(),
        override val supportsLowLatency: Boolean = false,
        val maxWidth: Int = 4096,
        val maxHeight: Int = 2160,
        val maxFps: Int = 60,
    ) : EncoderDescriptor {
        override fun supports(width: Int, height: Int, frameRate: Int) =
            width <= maxWidth && height <= maxHeight && frameRate <= maxFps
    }

    private val request = EncoderRequest(1920, 1080)

    private fun select(vararg e: EncoderDescriptor, req: EncoderRequest = request, sdk: Int = 34) = selectEncoder(e.toList(), req, sdk)

    private fun selectedName(choice: EncoderChoice) = (choice as EncoderChoice.Selected).encoder.name

    @Test
    fun `hardware hevc wins over hardware h264`() {
        val choice = select(Fake("c2.qti.avc.encoder", VideoCodec.H264), Fake("c2.qti.hevc.encoder", VideoCodec.HEVC))
        assertEquals("c2.qti.hevc.encoder", selectedName(choice))
    }

    @Test
    fun `falls back to hardware h264 without a fitting hardware hevc`() {
        val choice = select(
            Fake("c2.android.hevc.encoder", VideoCodec.HEVC, isHardware = false),
            Fake("c2.vendor.hevc.encoder", VideoCodec.HEVC, maxWidth = 1280, maxHeight = 720),
            Fake("c2.vendor.avc.encoder", VideoCodec.H264),
        )
        assertEquals("c2.vendor.avc.encoder", selectedName(choice))
        assertEquals(VideoCodec.H264, (choice as EncoderChoice.Selected).settings.codec)
    }

    @Test
    fun `software encoders are never chosen without the override`() {
        val choice = select(
            Fake("c2.android.hevc.encoder", VideoCodec.HEVC, isHardware = false),
            Fake("c2.android.avc.encoder", VideoCodec.H264, isHardware = false),
        )
        assertTrue(choice is EncoderChoice.NoEncoder)
        assertEquals("No hardware HEVC/H.264 encoder on this device", (choice as EncoderChoice.NoEncoder).reason)
    }

    @Test
    fun `the reason names the hardware encoders that did not fit`() {
        val choice = select(Fake("c2.small.avc.encoder", VideoCodec.H264, maxWidth = 1280)) as EncoderChoice.NoEncoder
        assertTrue(choice.reason, choice.reason.contains("1920x1080@30") && choice.reason.contains("c2.small.avc.encoder"))
    }

    @Test
    fun `debug override picks software only when no hardware encoder fits`() {
        val sw = Fake("c2.android.avc.encoder", VideoCodec.H264, isHardware = false)
        val allow = request.copy(allowSoftware = true)
        val choice = select(sw, req = allow) as EncoderChoice.Selected
        assertTrue(choice.isSoftwareOverride)
        assertEquals("c2.vendor.avc.encoder", selectedName(select(sw, Fake("c2.vendor.avc.encoder", VideoCodec.H264), req = allow)))
    }

    @Test
    fun `aliases are skipped`() {
        val choice = select(
            Fake("alias.hevc", VideoCodec.HEVC, isAlias = true),
            Fake("c2.vendor.avc.encoder", VideoCodec.H264),
        )
        assertEquals("c2.vendor.avc.encoder", selectedName(choice))
    }

    @Test
    fun `platform order decides between encoders of the same codec`() {
        val choice = select(Fake("first.hevc", VideoCodec.HEVC), Fake("second.hevc", VideoCodec.HEVC))
        assertEquals("first.hevc", selectedName(choice))
    }

    @Test
    fun `settings use cbr, hevc main, no b-frames, realtime priority`() {
        val s = settingsFor(Fake("hevc", VideoCodec.HEVC, profiles = setOf(Profiles.HEVC_MAIN, 2)), request, 34)
        assertEquals(BitrateMode.CBR, s.bitrateMode)
        assertEquals(Profiles.HEVC_MAIN, s.profile)
        assertEquals("Main", s.profileName)
        assertEquals(0, s.maxBFrames)
        assertTrue(s.realtimePriority)
        assertEquals(6_000_000, s.bitrateBps)
        assertEquals(2, s.keyframeIntervalSec)
        assertEquals(30, s.frameRate)
        assertEquals(1920 to 1080, s.width to s.height)
    }

    @Test
    fun `vbr when cbr is not supported`() {
        assertEquals(BitrateMode.VBR, settingsFor(Fake("x", VideoCodec.HEVC, supportsCbr = false), request, 34).bitrateMode)
    }

    @Test
    fun `h264 profile is high, else main, else the encoder default`() {
        fun profile(vararg p: Int) = settingsFor(Fake("avc", VideoCodec.H264, profiles = p.toSet()), request, 34).profile
        assertEquals(Profiles.AVC_HIGH, profile(Profiles.AVC_BASELINE, Profiles.AVC_MAIN, Profiles.AVC_HIGH))
        assertEquals(Profiles.AVC_MAIN, profile(Profiles.AVC_BASELINE, Profiles.AVC_MAIN))
        assertNull(profile(Profiles.AVC_BASELINE))
        assertNull(settingsFor(Fake("hevc", VideoCodec.HEVC), request, 34).withoutProfile().profile)
    }

    @Test
    fun `low latency only on api 30+ and when the encoder lists it`() {
        val ll = Fake("x", VideoCodec.HEVC, supportsLowLatency = true)
        assertTrue(settingsFor(ll, request, 30).lowLatency)
        assertFalse(settingsFor(ll, request, 29).lowLatency)
        assertFalse(settingsFor(Fake("y", VideoCodec.HEVC), request, 34).lowLatency)
    }

    @Test
    fun `hardware classification`() {
        // API 29+: the platform flags decide, known software names are always software.
        assertTrue(isHardwareEncoder("c2.qti.hevc.encoder", 34, isHardwareAccelerated = true, isSoftwareOnly = false))
        assertFalse(isHardwareEncoder("c2.qti.hevc.encoder", 34, isHardwareAccelerated = false, isSoftwareOnly = false))
        assertFalse(isHardwareEncoder("c2.vendor.encoder", 34, isHardwareAccelerated = true, isSoftwareOnly = true))
        assertFalse(isHardwareEncoder("c2.android.avc.encoder", 34, isHardwareAccelerated = true, isSoftwareOnly = false))
        // Before API 29 only the name tells.
        assertTrue(isHardwareEncoder("OMX.qcom.video.encoder.avc", 28, isHardwareAccelerated = false, isSoftwareOnly = false))
        assertFalse(isHardwareEncoder("OMX.google.h264.encoder", 28, isHardwareAccelerated = false, isSoftwareOnly = false))
        assertFalse(isHardwareEncoder("OMX.SEC.avc.sw.enc", 28, isHardwareAccelerated = false, isSoftwareOnly = false))
        assertFalse(isHardwareEncoder("c2.google.hevc.encoder", 26, isHardwareAccelerated = false, isSoftwareOnly = false))
    }

    @Test
    fun `a codec preference picks only that codec, auto keeps hevc first`() {
        val hevc = Fake("c2.qti.hevc.encoder", VideoCodec.HEVC)
        val avc = Fake("c2.qti.avc.encoder", VideoCodec.H264)
        assertEquals("c2.qti.hevc.encoder", selectedName(select(avc, hevc, req = request.copy(codec = CodecPreference.AUTO))))
        assertEquals("c2.qti.avc.encoder", selectedName(select(hevc, avc, req = request.copy(codec = CodecPreference.H264))))
        assertEquals("c2.qti.hevc.encoder", selectedName(select(avc, hevc, req = request.copy(codec = CodecPreference.HEVC))))
    }

    @Test
    fun `a codec preference without that hardware codec gives no encoder, with a reason`() {
        val avc = Fake("c2.qti.avc.encoder", VideoCodec.H264, maxFps = 30)
        val none = select(avc, req = request.copy(codec = CodecPreference.HEVC))
        assertEquals("No hardware HEVC encoder on this device", (none as EncoderChoice.NoEncoder).reason)
        val slow = select(avc, Fake("c2.qti.hevc.encoder", VideoCodec.HEVC), req = request.copy(frameRate = 60, codec = CodecPreference.H264))
        assertEquals(
            "No hardware H.264 encoder supports 1920x1080@60 (hardware: c2.qti.avc.encoder)",
            (slow as EncoderChoice.NoEncoder).reason,
        )
        assertEquals(60, (select(Fake("c2.qti.hevc.encoder", VideoCodec.HEVC), req = request.copy(frameRate = 60)) as EncoderChoice.Selected).settings.frameRate)
    }
}
