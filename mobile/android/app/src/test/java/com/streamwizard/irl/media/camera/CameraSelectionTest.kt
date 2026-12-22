package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.HD
import com.streamwizard.irl.media.camera.CameraFixtures.caps
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What a video restart opens (SWIRL-123 with SWIRL-107/108): the pipeline moves its
 * [CameraSelection] with every switch ([planSwitch] against the running camera) and zoom, and its
 * start, the watchdog's [com.streamwizard.irl.media.CameraEncodePipeline.restartVideo] and a
 * switch's encoder restart all open `selection.plan` at `selection.zoom`. Here the pipeline's
 * switch path is played on the S24-like fixture with a 1080p encoder.
 */
class CameraSelectionTest {

    private val lenses = s24Lenses
    private fun lens(key: String) = lenses.first { it.key == key }
    private val capsById = mapOf(
        "0" to caps("0", Facing.BACK, zoom = ZoomRange(0.6f, 10f)),
        "1" to caps("1", Facing.FRONT, zoom = ZoomRange(1f, 8f), stabilization = false),
        "2" to caps("2", Facing.BACK, zoom = ZoomRange(1f, 8f)),
    )

    private val selection = CameraSelection().apply { select(planCapture(capsById.getValue("0"))!!, 1f) }

    /** The pipeline's switchCamera: plan against what runs, then take over the result. */
    private fun move(key: String, zoom: Float = lens(key).zoomRatio, encoderSize: VideoSize = FULL_HD): SwitchAction {
        val target = lens(key)
        val action = planSwitch(true, selection.plan?.cameraId, encoderSize, target, capsById.getValue(target.cameraId), zoom = zoom)
        selection.apply(action, zoom)
        return action
    }

    @Test
    fun `a restart after moving to the tele lens opens the logical camera at the tele zoom`() {
        assertEquals(SwitchAction.Zoom(3f), move("back/tele/3"))
        assertEquals("0", selection.plan!!.cameraId)
        assertEquals(3f, selection.zoom)
        // A pinch on from there (the switch thread's setZoom, no planSwitch).
        selection.setZoom(4.2f)
        assertEquals(4.2f, selection.zoom)
        assertEquals("still the back camera with its stabilization", true, VIDEO_STABILIZATION_ON in selection.plan!!.processing.videoStabilization)
    }

    @Test
    fun `a restart after a flip opens the front camera with its own settings`() {
        val action = move("front/wide/1") as SwitchAction.Reopen
        assertSame(action.plan, selection.plan)
        assertEquals("1", selection.plan!!.cameraId)
        assertEquals(Facing.FRONT, selection.plan!!.facing)
        assertFalse("front camera has no stabilization", VIDEO_STABILIZATION_ON in selection.plan!!.processing.videoStabilization)
        assertEquals(FULL_HD, selection.plan!!.size)
        assertEquals(1f, selection.zoom)
        // And back again, zoomed in on the front camera first.
        selection.setZoom(2f)
        move("back/wide/1")
        assertEquals("0", selection.plan!!.cameraId)
        assertTrue(VIDEO_STABILIZATION_ON in selection.plan!!.processing.videoStabilization)
        assertEquals(1f, selection.zoom)
    }

    @Test
    fun `a flip that keeps the zoom keeps it for the restart`() {
        move("back/tele/3")
        move("front/wide/1", zoom = 3f)
        assertEquals("1", selection.plan!!.cameraId)
        assertEquals(3f, selection.zoom)
    }

    @Test
    fun `an encoder restart for another size keeps the new camera and its size`() {
        val small = caps("1", Facing.FRONT, sizes = listOf(HD), stabilization = false)
        val target = lens("front/wide/1")
        val action = planSwitch(true, "0", FULL_HD, target, small, zoom = 1f) as SwitchAction.Rebuild
        selection.apply(action, 1f)
        assertEquals("1", selection.plan!!.cameraId)
        assertEquals("the watchdog's restart opens it at the size of the rebuilt encoder", HD, selection.plan!!.size)
    }

    @Test
    fun `an unavailable lens changes nothing`() {
        move("back/tele/3")
        val before = selection.plan
        selection.apply(SwitchAction.Unavailable("camera 9 offers no video size"), 1f)
        assertSame(before, selection.plan)
        assertEquals(3f, selection.zoom)
    }
}
