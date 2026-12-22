package com.streamwizard.irl.media

import android.view.Surface
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.VideoSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-373: when the camera writes straight into the encoder, and when the GL stage is needed again. */
class GlBypassTest {
    private fun inputs(switchOn: Boolean = true, pip: Boolean = false, overlay: Boolean = false, degrees: Int = 0) =
        GlBypassInputs(switchOn = switchOn, pip = pip, overlay = overlay, streamDegrees = degrees)

    private val backPlan = CameraPlan("0", VideoSize(1920, 1080), null, false, SensorTimestampSource.REALTIME, 90)

    @Test
    fun `nothing to draw - bypass, with or without the orientation lock`() {
        assertTrue(glBypassAtStart(inputs()))
    }

    @Test
    fun `the developer switch off - stage`() {
        assertFalse(glBypassAtStart(inputs(switchOn = false)))
    }

    @Test
    fun `a stream that already needed the stage keeps it at a later start`() {
        assertFalse(glBypassAtStart(inputs(), stageKept = true))
    }

    @Test
    fun `PiP, the overlay or a turned stream - stage`() {
        assertFalse(glBypassAtStart(inputs(pip = true)))
        assertFalse(glBypassAtStart(inputs(overlay = true)))
        assertFalse(glBypassAtStart(inputs(degrees = 180)))
    }

    @Test
    fun `the stage is needed for PiP, the overlay or a turn only`() {
        assertFalse(glStageNeeded(pip = false, overlay = false, streamDegrees = 0))
        assertTrue(glStageNeeded(pip = true, overlay = false, streamDegrees = 0))
        assertTrue(glStageNeeded(pip = false, overlay = true, streamDegrees = 0))
        assertTrue(glStageNeeded(pip = false, overlay = false, streamDegrees = 180))
    }

    @Test
    fun `Go Live - a bypassed run restarts with the stage only when turned, PiP or overlay`() {
        assertTrue(glStageNeededToGoLive(bypassed = true, inputs(degrees = 180)))
        assertTrue(glStageNeededToGoLive(bypassed = true, inputs(overlay = true)))
        assertFalse("still fits (lock on or off): no restart", glStageNeededToGoLive(bypassed = true, inputs()))
        assertFalse("a stage run never restarts for it", glStageNeededToGoLive(bypassed = false, inputs(degrees = 180)))
    }

    @Test
    fun `live turn on a bypassed run - one restart with the stage`() {
        val turned = inputs(degrees = 180)
        assertTrue(glStageMissing(bypassed = true, fed = true, turned))
        // The restart starts with the stage; the same turn seen again asks for nothing.
        val bypassedAfter = glBypassAtStart(turned)
        assertFalse(bypassedAfter)
        assertFalse(glStageMissing(bypassedAfter, fed = true, turned))
    }

    @Test
    fun `turn back to 0 on a staged run - no restart, and later starts in the stream keep the stage`() {
        assertFalse(glStageMissing(bypassed = false, fed = true, inputs()))
        assertFalse(glBypassAtStart(inputs(), stageKept = true))
    }

    @Test
    fun `turn while offline - no restart, the preview stage draws the preview`() {
        assertFalse(glStageMissing(bypassed = true, fed = false, inputs(degrees = 180)))
        assertTrue("PiP still needs it offline", glStageMissing(bypassed = true, fed = false, inputs(pip = true)))
    }

    @Test
    fun `the inputs come from the right places`() {
        val i = glBypassInputs(
            switchOn = true,
            pipWanted = false,
            overlayWanted = VideoSize(1280, 720),
            lockedRotation = null,
            displayRotation = Surface.ROTATION_90,
            plan = backPlan,
        )
        assertEquals(GlBypassInputs(switchOn = true, pip = false, overlay = true, streamDegrees = 0), i)
        val other = glBypassInputs(false, true, null, null, Surface.ROTATION_270, backPlan)
        assertEquals(GlBypassInputs(switchOn = false, pip = true, overlay = false, streamDegrees = 180), other)
    }

    @Test
    fun `a cover card needs the stage like the overlay (SWIRL-379)`() {
        val i = glBypassInputs(true, false, null, null, Surface.ROTATION_90, backPlan, coverOn = true)
        assertEquals(GlBypassInputs(switchOn = true, pip = false, overlay = true, streamDegrees = 0), i)
        assertFalse(glBypassAtStart(i))
        assertTrue(glStageMissing(bypassed = true, fed = false, i))
    }

    @Test
    fun `preview output - the largest size with the stream's aspect within 1280x720 (SWIRL-403)`() {
        val sizes = listOf(VideoSize(3840, 2160), VideoSize(1920, 1080), VideoSize(1280, 720), VideoSize(1440, 1080), VideoSize(960, 540), VideoSize(640, 480))
        assertEquals(VideoSize(1280, 720), previewOutputSize(sizes, VideoSize(1920, 1080)))
        assertEquals(VideoSize(640, 480), previewOutputSize(sizes, VideoSize(1440, 1080)))
        assertEquals("a 720p stream: its own size", VideoSize(1280, 720), previewOutputSize(sizes, VideoSize(1280, 720)))
    }

    @Test
    fun `preview output - none fits 1280x720, the smallest of the aspect below the stream (SWIRL-403)`() {
        val sizes = listOf(VideoSize(1280, 720), VideoSize(3440, 1440), VideoSize(2580, 1080), VideoSize(1720, 720))
        assertEquals(VideoSize(1720, 720), previewOutputSize(sizes, VideoSize(3440, 1440)))
    }

    @Test
    fun `preview output - nothing smaller of the aspect, no second output rather than a full-size one (SWIRL-403)`() {
        assertNull(previewOutputSize(listOf(VideoSize(1280, 720), VideoSize(2560, 1080)), VideoSize(2560, 1080)))
        assertNull(previewOutputSize(emptyList(), VideoSize(1920, 1080)))
    }

    @Test
    fun `a pinned rotation wins over the display's`() {
        val i = glBypassInputs(true, false, null, Surface.ROTATION_90, Surface.ROTATION_270, backPlan)
        assertEquals(0, i.streamDegrees)
    }
}
