package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-475: the camera power test switches; the defaults must be today's set-up. */
class CameraPowerTest {
    private val s24Fps = listOf(FpsRange(15, 15), FpsRange(24, 24), FpsRange(15, 30), FpsRange(30, 30), FpsRange(15, 60), FpsRange(60, 60))

    @Test
    fun `defaults - no switch, no restart, normal style`() {
        val p = CameraPower()
        assertFalse(p.restartAtGoLive)
        assertEquals("none", p.toString())
        assertEquals(CaptureStyle.NORMAL, CaptureStyle.of(pip = false, power = p))
        assertNull(preLiveFpsRange(p, s24Fps, encoding = false))
    }

    @Test
    fun `pre-live fps only before live, back to the plan when encoding`() {
        assertEquals(FpsRange(15, 15), preLiveFpsRange(CameraPower(preLiveFps = 15), s24Fps, encoding = false))
        assertEquals(FpsRange(24, 24), preLiveFpsRange(CameraPower(preLiveFps = 24), s24Fps, encoding = false))
        assertNull(preLiveFpsRange(CameraPower(preLiveFps = 15), s24Fps, encoding = true))
        assertNull(preLiveFpsRange(CameraPower(preLiveFps = 15), null, encoding = false))
        assertTrue(CameraPower(preLiveFps = 24).restartAtGoLive)
        assertTrue(CameraPower(noEncoderBeforeLive = true).restartAtGoLive)
        assertFalse(CameraPower(liveHdrOff = true, physicalMain = true, dropHiddenPreview = true).restartAtGoLive)
    }

    @Test
    fun `capture styles - video call and preview template, PiP keeps its own`() {
        val call = CaptureStyle.of(false, CameraPower(captureStyle = PowerCaptureStyle.VIDEO_CALL))
        assertEquals(CameraDevice.TEMPLATE_RECORD, call.template)
        assertTrue(call.streamUseCase && call.videoCall)
        val preview = CaptureStyle.of(false, CameraPower(captureStyle = PowerCaptureStyle.PREVIEW))
        assertEquals(CameraDevice.TEMPLATE_PREVIEW, preview.template)
        assertFalse(preview.streamUseCase)
        assertTrue(preview.sessionParameters && preview.processing)
        val all = CameraPower(PowerCaptureStyle.PREVIEW, 15, true, true, true, true)
        assertEquals(CaptureStyle.PIP, CaptureStyle.of(pip = true, power = all, physicalId = "5"))
        val withPhysical = CaptureStyle.of(false, CameraPower(liveHdrOff = true), physicalId = "5")
        assertTrue(withPhysical.liveHdrOff)
        assertEquals("5", withPhysical.physicalId)
    }

    @Test
    fun `VIDEO_CALL where offered, else as today`() {
        val videoCall = 5L
        val videoRecord = 3L
        assertEquals(videoCall, encoderStreamUseCase(35, longArrayOf(0, 1, 2, 3, 4, 5, 6), rejected = false, videoCall = true))
        assertEquals(videoRecord, encoderStreamUseCase(35, longArrayOf(0, 3), rejected = false, videoCall = true))
        // S21+: no use cases listed at all.
        assertNull(encoderStreamUseCase(35, null, rejected = false, videoCall = true))
        assertNull(encoderStreamUseCase(35, longArrayOf(5), rejected = true, videoCall = true))
        assertEquals("VIDEO_CALL", streamUseCaseName(videoCall))
        assertEquals("default", streamUseCaseName(null))
    }

    @Test
    fun `adb extras - known keys in their type, strings coerced, the rest refused`() {
        val c = CameraPowerSwitches
        assertEquals("video_call", c.coerce(c.KEY_STYLE, "video_call"))
        assertNull(c.coerce(c.KEY_STYLE, "fast"))
        assertEquals(15, c.coerce(c.KEY_PRE_LIVE_FPS, 15))
        assertEquals(24, c.coerce(c.KEY_PRE_LIVE_FPS, "24"))
        assertEquals(0, c.coerce(c.KEY_PRE_LIVE_FPS, 0L))
        assertNull(c.coerce(c.KEY_PRE_LIVE_FPS, true))
        assertNull(c.coerce(c.KEY_PRE_LIVE_FPS, "fast"))
        assertNull(c.coerce(c.KEY_PRE_LIVE_FPS, 120))
        assertEquals(true, c.coerce(c.KEY_LIVE_HDR_OFF, true))
        assertEquals(true, c.coerce(c.KEY_PHYSICAL_MAIN, "TRUE"))
        assertEquals(false, c.coerce(c.KEY_DROP_PREVIEW, "false"))
        assertNull(c.coerce(c.KEY_NO_ENCODER, 1))
        assertNull(c.coerce(c.KEY_NO_ENCODER, "yes"))
        assertNull(c.coerce("scene_mode_off", true))
        assertEquals("plain", c.coerce(c.KEY_PIP_TRY, "plain"))
        assertEquals("session", c.coerce(c.KEY_PIP_TRY, "session"))
        assertNull(c.coerce(c.KEY_PIP_TRY, "warm"))
        assertEquals(PipTry.REOPEN, PipTry.fromKey(null))
        assertEquals(PipTry.PLAIN, PipTry.fromKey("plain"))
    }

    @Test
    fun `main physical camera - closest angle of view to the logical camera`() {
        val logical = CameraDescription(
            "0", Facing.BACK, focalLengthsMm = listOf(6.3f), sensorWidthMm = 9.8f, sensorHeightMm = 7.4f,
            physicalIds = listOf("2", "5", "6", "7"),
        )
        val physical = mapOf(
            "2" to CameraDescription("2", Facing.BACK, focalLengthsMm = listOf(2.2f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f),
            "5" to CameraDescription("5", Facing.BACK, focalLengthsMm = listOf(6.3f), sensorWidthMm = 9.6f, sensorHeightMm = 7.2f),
            "6" to CameraDescription("6", Facing.BACK, focalLengthsMm = listOf(6.7f), sensorWidthMm = 3.6f, sensorHeightMm = 2.7f),
            "7" to CameraDescription("7", Facing.BACK, focalLengthsMm = listOf(18f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f),
        )
        assertEquals("5", mainPhysicalId(logical, physical))
        assertEquals("5", mainPhysicalId(CameraInventory(listOf(logical), physical), "0"))
        assertNull(mainPhysicalId(CameraInventory(listOf(logical), physical), "1"))
        assertNull(mainPhysicalId(logical.copy(physicalIds = emptyList()), physical))
        assertNull(mainPhysicalId(logical.copy(sensorWidthMm = null), physical))
    }
}
