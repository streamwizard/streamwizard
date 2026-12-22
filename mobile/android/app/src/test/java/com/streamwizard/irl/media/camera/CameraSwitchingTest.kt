package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource
import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.HD
import com.streamwizard.irl.media.camera.CameraFixtures.caps
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraSwitchingTest {

    private val lenses = s24Lenses
    private fun lens(key: String) = lenses.first { it.key == key }
    private val backCaps = caps("0", Facing.BACK, zoom = ZoomRange(0.6f, 10f))
    private val frontCaps = caps("1", Facing.FRONT, stabilization = false)

    @Test
    fun `camera off - the lens becomes the next start's plan`() {
        val action = planSwitch(running = false, activeCameraId = null, encoderSize = null, target = lens("front/wide/1"), caps = frontCaps)
        val plan = (action as SwitchAction.Idle).plan
        assertEquals("1", plan.cameraId)
        assertEquals(FULL_HD, plan.size)
        assertEquals(Facing.FRONT, plan.facing)
    }

    @Test
    fun `another lens of the running logical camera is a zoom ratio, no reopen`() {
        assertEquals(SwitchAction.Zoom(0.6f), planSwitch(true, "0", FULL_HD, lens("back/ultrawide/0.6"), backCaps))
        assertEquals(SwitchAction.Zoom(3f), planSwitch(true, "0", FULL_HD, lens("back/tele/3"), backCaps))
        assertEquals(SwitchAction.Zoom(1f), planSwitch(true, "0", FULL_HD, lens("back/wide/1"), backCaps))
    }

    @Test
    fun `another camera with the encoder's size gets a new encoder at that size`() {
        val action = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), frontCaps) as SwitchAction.Reopen
        assertTrue(action.newEncoder)
        assertTrue(action.recreatesEncoder)
        assertEquals(FULL_HD, action.plan.size)
        assertEquals(FpsRange(30, 30), action.plan.fpsRange)
        assertNull(describeSwitch(action, lens("front/wide/1")))
        // The emulator's 720p encoder: a camera that also has 1080p is still opened at 720p.
        val at720 = planSwitch(true, "0", HD, lens("front/wide/1"), frontCaps) as SwitchAction.Reopen
        assertEquals(HD, at720.plan.size)
    }

    @Test
    fun `stabilization is chosen again for every camera`() {
        val front = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), frontCaps) as SwitchAction.Reopen
        assertFalse(VIDEO_STABILIZATION_ON in front.plan.processing.videoStabilization)
        val back = planSwitch(true, "1", FULL_HD, lens("back/wide/1"), backCaps) as SwitchAction.Reopen
        assertTrue(VIDEO_STABILIZATION_ON in back.plan.processing.videoStabilization)
        assertEquals(ZoomRange(0.6f, 10f), back.plan.zoomRatioRange)
    }

    @Test
    fun `a camera without the encoder's size restarts the encoder at its nearest size`() {
        val small = caps("1", Facing.FRONT, sizes = listOf(HD, VideoSize(640, 480)), fps = listOf(FpsRange(15, 24), FpsRange(24, 24)))
        val action = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), small) as SwitchAction.Rebuild
        assertEquals(HD, action.plan.size)
        assertEquals(FULL_HD, action.fromSize)
        assertEquals(FpsRange(24, 24), action.plan.fpsRange)
        assertEquals(
            "Front 1x: no 1920x1080, encoder restarted at 1280x720, fps [24,24] (nearest to 30)",
            describeSwitch(action, lens("front/wide/1")),
        )
    }

    @Test
    fun `preview only (no encoder) reopens at the camera's own size`() {
        val action = planSwitch(true, "0", null, lens("front/wide/1"), frontCaps) as SwitchAction.Reopen
        assertEquals(FULL_HD, action.plan.size)
        assertFalse("no encoder to protect", action.newEncoder)
        assertFalse(action.recreatesEncoder)
    }

    /**
     * The S24 Ultra finding: back (stabilized) and front (not) deliver gralloc buffers of
     * different vendor formats, and `c2.qti.hevc.encoder` keeps the format of the first buffer it
     * saw, so the other camera came out green. Every move to another camera id while live gets a
     * new encoder; the lenses of the logical back camera keep it.
     */
    @Test
    fun `while live only another camera id recreates the encoder`() {
        val capsById = mapOf("0" to backCaps, "1" to frontCaps)
        fun from(active: String, key: String) = lens(key).let { planSwitch(true, active, FULL_HD, it, capsById.getValue(it.cameraId)) }
        val recreates = lenses.associate { it.key to from("0", it.key).recreatesEncoder }
        assertEquals(
            mapOf(
                "back/ultrawide/0.6" to false,
                "back/wide/1" to false,
                "back/tele/3" to false,
                "back/tele/5" to false,
                "front/wide/1" to true,
            ),
            recreates,
        )
        // And from the front camera back to every back lens.
        assertTrue(lenses.filter { it.facing == Facing.BACK }.all { from("1", it.key).recreatesEncoder })
        assertFalse(from("1", "front/wide/1").recreatesEncoder)
    }

    @Test
    fun `an encoder restart for another size, a zoom, the next start and an unusable lens`() {
        val small = caps("1", Facing.FRONT, sizes = listOf(HD))
        assertTrue(planSwitch(true, "0", FULL_HD, lens("front/wide/1"), small).recreatesEncoder)
        assertFalse(SwitchAction.Zoom(3f).recreatesEncoder)
        assertFalse(planSwitch(false, null, null, lens("front/wide/1"), frontCaps).recreatesEncoder)
        assertFalse(SwitchAction.Unavailable("camera 9 offers no video size").recreatesEncoder)
    }

    @Test
    fun `a camera without video sizes is unavailable`() {
        val none = caps("1", Facing.FRONT, sizes = emptyList())
        val action = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), none)
        assertTrue(action is SwitchAction.Unavailable)
        assertEquals("Front 1x not available: camera 1 offers no video size", describeSwitch(action, lens("front/wide/1")))
        assertTrue(planSwitch(false, null, null, lens("front/wide/1"), none) is SwitchAction.Unavailable)
    }

    @Test
    fun `the nearest mode is described`() {
        val slow = caps("1", Facing.FRONT, fps = listOf(FpsRange(15, 15), FpsRange(60, 60)))
        val action = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), slow)
        assertEquals("Front 1x: fps [60,60] (nearest to 30)", describeSwitch(action, lens("front/wide/1")))
        val noRanges = caps("1", Facing.FRONT, fps = emptyList())
        assertEquals("Front 1x: camera default fps", describeSwitch(planSwitch(true, "0", FULL_HD, lens("front/wide/1"), noRanges), lens("front/wide/1")))
    }

    @Test
    fun `the stream's size and fps (SWIRL-117) plan an idle switch and word the note`() {
        val action = planSwitch(false, null, null, lens("front/wide/1"), frontCaps, fps = 60, size = HD)
        val plan = (action as SwitchAction.Idle).plan
        assertEquals(HD, plan.size)
        assertEquals(FpsRange(24, 60), plan.fpsRange)
        assertEquals("Front 1x: fps [24,60] (nearest to 60)", describeSwitch(action, lens("front/wide/1"), 60, HD))
        assertNull(describeSwitch(planSwitch(false, null, null, lens("front/wide/1"), frontCaps, size = HD), lens("front/wide/1"), size = HD))
    }

    @Test
    fun `a flip at the encoder's size keeps the encoder through the GL stage (SWIRL-293)`() {
        val flip = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), frontCaps)
        fun keeps(glStage: Boolean = true, sdk: Int = 36, from: SensorTimestampSource = SensorTimestampSource.REALTIME) =
            flip.keepsEncoder(glStage, sdk, from, streamFps = 30, encoderFps = 30)
        assertTrue(keeps())
        assertFalse("no GL stage: the camera would feed the encoder directly", keeps(glStage = false))
        // Below API 33 the pts clock is the camera's own: only the same timestamp source keeps it.
        assertTrue(keeps(sdk = 32))
        assertFalse(keeps(sdk = 32, from = SensorTimestampSource.UNKNOWN))
        assertTrue("API 33+: every camera on BOOTTIME", keeps(sdk = 33, from = SensorTimestampSource.UNKNOWN))
    }

    @Test
    fun `a flip keeps the encoder only at the encoder's frame rate`() {
        val front30 = caps("1", Facing.FRONT, fps = listOf(FpsRange(15, 30), FpsRange(30, 30)))
        val front60 = caps("1", Facing.FRONT, fps = listOf(FpsRange(30, 30), FpsRange(60, 60)))
        val rt = SensorTimestampSource.REALTIME
        // A 60 fps stream flipping to a lens that tops out at 30: a new 30 fps encoder, not a 60 fps one fed 30.
        val to30 = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), front30, fps = 60)
        assertFalse(to30.keepsEncoder(true, 36, rt, streamFps = 60, encoderFps = 60))
        val to60 = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), front60, fps = 60)
        assertTrue(to60.keepsEncoder(true, 36, rt, streamFps = 60, encoderFps = 60))
        // The running encoder already at 30 (started on a lens without 60): a 30 fps lens keeps it.
        assertTrue(to30.keepsEncoder(true, 36, rt, streamFps = 60, encoderFps = 30))
        // A range that reaches past the stream's rate still gives the stream's rate.
        val wide = planSwitch(true, "0", FULL_HD, lens("front/wide/1"), caps("1", Facing.FRONT, fps = listOf(FpsRange(24, 60))))
        assertTrue(wide.keepsEncoder(true, 36, rt, streamFps = 30, encoderFps = 30))
        assertFalse("no encoder info", to60.keepsEncoder(true, 36, rt, streamFps = 60, encoderFps = null))
    }

    @Test
    fun `another size, a zoom, preview only and the next start never keep an encoder`() {
        val small = caps("1", Facing.FRONT, sizes = listOf(HD))
        val actions = listOf(
            planSwitch(true, "0", FULL_HD, lens("front/wide/1"), small), // Rebuild
            planSwitch(true, "0", FULL_HD, lens("back/tele/3"), backCaps), // Zoom
            planSwitch(true, "0", null, lens("front/wide/1"), frontCaps), // Reopen, no encoder
            planSwitch(false, null, null, lens("front/wide/1"), frontCaps), // Idle
        )
        actions.forEach { assertFalse("$it", it.keepsEncoder(true, 36, SensorTimestampSource.REALTIME, 30, 30)) }
    }
}
