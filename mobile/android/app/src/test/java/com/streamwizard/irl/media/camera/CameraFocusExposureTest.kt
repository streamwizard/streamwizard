package com.streamwizard.irl.media.camera

import android.view.Surface
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraFocusExposureTest {
    private val eps = 1e-6f

    private fun assertPoint(expected: Pair<Float, Float>, actual: Pair<Float, Float>, what: String) {
        assertEquals("$what x", expected.first, actual.first, eps)
        assertEquals("$what y", expected.second, actual.second, eps)
    }

    @Test
    fun `EV is shown in tenths with a sign`() {
        assertEquals("0 EV", formatEv(0, 1f / 3))
        assertEquals("+0.7 EV", formatEv(2, 1f / 3))
        assertEquals("-1.0 EV", formatEv(-3, 1f / 3))
        assertEquals("+2.0 EV", formatEv(12, 1f / 6))
        assertEquals("0 EV", formatEv(5, 0f))
    }

    @Test
    fun `support clamps the EV index and knows what a tap does`() {
        val s = FocusExposureSupport(1, 1, -12..12, 1f / 6, aeLockAvailable = true, afAuto = true)
        assertEquals(12, s.clampEv(40))
        assertEquals(-12, s.clampEv(-40))
        assertTrue(s.canEv && s.canTap)
        assertFalse(FocusExposureSupport.NONE.canEv)
        assertFalse(FocusExposureSupport.NONE.canTap)
        assertTrue("a fixed-focus camera still meters", s.copy(maxAfRegions = 0, afAuto = false).canTap)
        assertFalse("AF regions without AF auto and no AE regions", s.copy(maxAeRegions = 0, afAuto = false).canTap)
    }

    @Test
    fun `the centre maps to the centre in every rotation, facing and mirror`() {
        val rotations = listOf(Surface.ROTATION_0, Surface.ROTATION_90, Surface.ROTATION_180, Surface.ROTATION_270)
        for (r in rotations) for (front in listOf(false, true)) for (mirrored in listOf(false, true)) {
            val sensor = if (front) 270 else 90
            assertPoint(0.5f to 0.5f, sensorPoint(0.5f, 0.5f, r, sensor, front, mirrored), "r$r front $front mirrored $mirrored")
        }
    }

    // A point at the top left of the view (x 0.2, y 0.1), sensor 90 back / 270 front (the usual phone).
    private fun map(rotation: Int, front: Boolean, mirrored: Boolean) =
        sensorPoint(0.2f, 0.1f, rotation, if (front) 270 else 90, front, mirrored)

    @Test
    fun `landscape back camera - the turn the stream gets`() {
        // ROTATION_90: back turn (90 - 90) = 0, the view is the sensor picture.
        assertPoint(0.2f to 0.1f, map(Surface.ROTATION_90, front = false, mirrored = false), "back 90")
        // ROTATION_270: turn 180.
        assertPoint(0.8f to 0.9f, map(Surface.ROTATION_270, front = false, mirrored = false), "back 270")
        // A back preview is never mirrored, but the flag is honoured.
        assertPoint(0.8f to 0.1f, map(Surface.ROTATION_90, front = false, mirrored = true), "back 90 mirrored")
        assertPoint(0.2f to 0.9f, map(Surface.ROTATION_270, front = false, mirrored = true), "back 270 mirrored")
    }

    @Test
    fun `landscape front camera - mirror is left-right on screen`() {
        // ROTATION_90: front turn (270 + 90) = 0.
        assertPoint(0.2f to 0.1f, map(Surface.ROTATION_90, front = true, mirrored = false), "front 90")
        assertPoint(0.8f to 0.1f, map(Surface.ROTATION_90, front = true, mirrored = true), "front 90 mirrored")
        // ROTATION_270: turn (270 + 270) % 360 = 180.
        assertPoint(0.8f to 0.9f, map(Surface.ROTATION_270, front = true, mirrored = false), "front 270")
        assertPoint(0.2f to 0.9f, map(Surface.ROTATION_270, front = true, mirrored = true), "front 270 mirrored")
    }

    @Test
    fun `portrait turns a quarter`() {
        // Back ROTATION_0: turn 90, the view's top left is the sensor's bottom left.
        assertPoint(0.1f to 0.8f, map(Surface.ROTATION_0, front = false, mirrored = false), "back 0")
        // Back ROTATION_180: turn (90 - 180) = 270.
        assertPoint(0.9f to 0.2f, map(Surface.ROTATION_180, front = false, mirrored = false), "back 180")
        // Front ROTATION_0: turn 270; mirrored first flips x.
        assertPoint(0.9f to 0.2f, map(Surface.ROTATION_0, front = true, mirrored = false), "front 0")
        assertPoint(0.9f to 0.8f, map(Surface.ROTATION_0, front = true, mirrored = true), "front 0 mirrored")
        // Front ROTATION_180: turn (270 + 180) % 360 = 90.
        assertPoint(0.1f to 0.8f, map(Surface.ROTATION_180, front = true, mirrored = false), "front 180")
        assertPoint(0.1f to 0.2f, map(Surface.ROTATION_180, front = true, mirrored = true), "front 180 mirrored")
    }

    @Test
    fun `the camera's own preview is mirrored where the mirror mode or the system makes it so`() {
        assertTrue(previewShownMirrored(34, front = true, mirrorWanted = true, stageDrawn = false))
        assertFalse(previewShownMirrored(36, front = true, mirrorWanted = false, stageDrawn = false))
        assertTrue("below 33 the system mirrors", previewShownMirrored(30, front = true, mirrorWanted = false, stageDrawn = false))
        assertFalse(previewShownMirrored(30, front = false, mirrorWanted = true, stageDrawn = false))
    }

    @Test
    fun `a stage-drawn preview is mirrored exactly per the setting, on every API (SWIRL-403)`() {
        assertTrue(previewShownMirrored(34, front = true, mirrorWanted = true, stageDrawn = true))
        assertFalse(previewShownMirrored(36, front = true, mirrorWanted = false, stageDrawn = true))
        assertFalse("not the system's mirror below 33", previewShownMirrored(30, front = true, mirrorWanted = false, stageDrawn = true))
        assertFalse("back camera never", previewShownMirrored(36, front = false, mirrorWanted = true, stageDrawn = true))
    }

    @Test
    fun `ratio zoom - the region is in the whole array, the 16 by 9 output cropped from 4 by 3`() {
        // 4000x3000 array, 1920x1080 output: shown 4000x2250 from y 375. Side 10% of 2250 = 225.
        val centre = meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.RATIO, 2f, 0.5f, 0.5f)
        assertEquals(CropRect(1888, 1388, 2113, 1613), centre)
        // The ratio does not change the coordinates (post-zoom field of view).
        assertEquals(centre, meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.RATIO, 5f, 0.5f, 0.5f))
        // A corner stays inside the shown picture's frame (the array).
        assertEquals(CropRect(0, 375, 225, 600), meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.RATIO, 1f, 0f, 0f))
        assertEquals(CropRect(3775, 2400, 4000, 2625), meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.RATIO, 1f, 1f, 1f))
    }

    @Test
    fun `crop zoom - the region lies inside the crop`() {
        // Zoom 2: crop (1000,750)-(3000,2250), 2000x1500; shown 2000x1125 from y 937.5. Side 112.5 -> 113 (rounded).
        val crop = cropRegion(4000, 3000, 2f)
        val r = meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.CROP, 2f, 0f, 0f)!!
        assertEquals(crop.left, r.left)
        assertTrue(r.top >= crop.top && r.bottom <= crop.bottom)
        assertEquals(113, r.width)
        val centre = meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.CROP, 2f, 0.5f, 0.5f)!!
        assertEquals(2000f, (centre.left + centre.right) / 2f, 1f)
        assertEquals(1500f, (centre.top + centre.bottom) / 2f, 1f)
        val far = meteringRegion(4000, 3000, VideoSize(1920, 1080), ZoomMethod.CROP, 2f, 1f, 1f)!!
        assertTrue(far.right <= crop.right && far.bottom <= crop.bottom)
    }

    @Test
    fun `a 4 by 3 output on a 16 by 9 array crops the sides`() {
        val r = meteringRegion(1600, 900, VideoSize(640, 480), ZoomMethod.NONE, 1f, 0f, 0.5f)!!
        // Shown 1200x900 from x 200; side 90.
        assertEquals(CropRect(200, 405, 290, 495), r)
    }

    @Test
    fun `no region without the array size`() {
        assertNull(meteringRegion(0, 0, VideoSize(1920, 1080), ZoomMethod.RATIO, 1f, 0.5f, 0.5f))
    }

    @Test
    fun `the log line names mode, point, region and EV`() {
        val s = FocusExposureSupport(1, 1, -6..6, 1f / 3, true, true)
        assertEquals("focus/exposure AUTO, EV +0.7 EV (index 2)", describeFocus(FocusExposure(evIndex = 2), null, s))
        assertEquals(
            "focus/exposure LOCKED at sensor (0.25, 0.5), region [1,2,3,4], EV 0 EV (index 0)",
            describeFocus(FocusExposure(FocusMode.LOCKED, 0.25f, 0.5f), CropRect(1, 2, 3, 4), s),
        )
    }
}
