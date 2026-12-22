package com.streamwizard.irl.media.camera

import kotlin.math.ln
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraZoomTest {
    private val s24 = ZoomSupport(ZoomMethod.RATIO, ZoomRange(0.6f, 10f))
    private val crop = ZoomSupport(ZoomMethod.CROP, ZoomRange(1f, 8f))

    @Test
    fun `zoom ratio on API 30+ with a range, else crop zoom, else none`() {
        assertEquals(s24, zoomSupport(30, ZoomRange(0.6f, 10f), maxDigitalZoom = 10f))
        assertEquals(s24, zoomSupport(36, ZoomRange(0.6f, 10f), maxDigitalZoom = 1f))
        // Below API 30 the range cannot be used; a camera without one falls back to the crop region.
        assertEquals(crop, zoomSupport(29, ZoomRange(0.6f, 10f), maxDigitalZoom = 8f))
        assertEquals(crop, zoomSupport(33, null, maxDigitalZoom = 8f))
        assertEquals(crop, zoomSupport(33, ZoomRange(1f, 1f), maxDigitalZoom = 8f))
        assertEquals(ZoomSupport.NONE, zoomSupport(33, null, maxDigitalZoom = 1f))
        assertFalse(ZoomSupport.NONE.canZoom)
        assertTrue(crop.canZoom)
    }

    @Test
    fun `zoom is clamped to the camera's range`() {
        assertEquals(0.6f, s24.clamp(0.3f))
        assertEquals(10f, s24.clamp(25f))
        assertEquals(2.5f, s24.clamp(2.5f))
        assertEquals(1f, s24.clamp(Float.NaN))
        assertEquals(1f, crop.clamp(0.6f))
        assertEquals(1f, ZoomSupport.NONE.clamp(3f))
    }

    @Test
    fun `pinch multiplies the zoom by the gesture scale`() {
        assertEquals(1.5f, pinchZoom(1f, 1.5f, s24), 1e-6f)
        var z = 1f
        repeat(10) { z = pinchZoom(z, 1.1f, s24) }
        assertEquals(2.5937f, z, 1e-3f)
        // Spreading and pinching back by the same amount returns to the start.
        repeat(10) { z = pinchZoom(z, 1 / 1.1f, s24) }
        assertEquals(1f, z, 1e-4f)
        // The whole range, and no further.
        assertEquals(10f, pinchZoom(4f, 5f, s24))
        assertEquals(0.6f, pinchZoom(1f, 0.1f, s24))
        // Bad scales and no zoom change nothing.
        assertEquals(2f, pinchZoom(2f, 0f, s24))
        assertEquals(2f, pinchZoom(2f, Float.NaN, s24))
        assertEquals(1f, pinchZoom(1f, 2f, ZoomSupport.NONE))
    }

    @Test
    fun `volume keys step by 1_2x per press and 1_04x per repeat`() {
        assertEquals(1.2f, volumeZoom(1f, up = true, repeat = false, support = s24), 1e-6f)
        assertEquals(1f / 1.2f, volumeZoom(1f, up = false, repeat = false, support = s24), 1e-6f)
        assertEquals(2.08f, volumeZoom(2f, up = true, repeat = true, support = s24), 1e-5f)
        assertEquals(10f, volumeZoom(9.5f, up = true, repeat = false, support = s24))
        assertEquals(0.6f, volumeZoom(0.65f, up = false, repeat = false, support = s24))
        assertEquals(1f, volumeZoom(1f, up = false, repeat = false, support = crop))
        assertEquals("no zoom: stays at 1x", 1f, volumeZoom(2f, up = true, repeat = false, support = ZoomSupport.NONE))
    }

    @Test
    fun `crossing 1x with the volume keys stops at 1x`() {
        assertEquals(1f, volumeZoom(0.9f, up = true, repeat = false, support = s24))
        assertEquals(1f, volumeZoom(1.1f, up = false, repeat = false, support = s24))
        assertEquals(1f, volumeZoom(0.98f, up = true, repeat = true, support = s24))
    }

    @Test
    fun `the full S24 range takes 16 presses`() {
        var z = 0.6f
        var presses = 0
        while (z < 10f) {
            z = volumeZoom(z, up = true, repeat = false, support = s24)
            presses++
        }
        // 0.6 -> 1 (stops at 1x) is 3 presses, 1 -> 10 is ceil(ln 10 / ln 1.2) = 13.
        assertEquals(3 + Math.ceil(ln(10.0) / ln(1.2)).toInt(), presses)
    }

    @Test
    fun `crop region is the centred 1 over zoom of the active array`() {
        assertEquals(CropRect(0, 0, 4000, 3000), cropRegion(4000, 3000, 1f))
        assertEquals(CropRect(0, 0, 4000, 3000), cropRegion(4000, 3000, 0.5f))
        assertEquals(CropRect(1000, 750, 3000, 2250), cropRegion(4000, 3000, 2f))
        val max = cropRegion(4000, 3000, 8f)
        assertEquals(500, max.width)
        assertEquals(375, max.height)
        assertEquals(1750, max.left)
        assertEquals(1312, max.top)
        val odd = cropRegion(4032, 3024, 3f)
        assertEquals(1344, odd.width)
        assertEquals(1008, odd.height)
        assertEquals(CropRect(0, 0, 4000, 3000), cropRegion(4000, 3000, Float.NaN))
    }

    @Test
    fun `zoom factor text`() {
        assertEquals("0.6x", formatZoom(0.6f))
        assertEquals("1.0x", formatZoom(1f))
        assertEquals("2.5x", formatZoom(2.46f))
        assertEquals("9.9x", formatZoom(9.94f))
        assertEquals("10x", formatZoom(10f))
        assertEquals("12x", formatZoom(12.3f))
    }
}
