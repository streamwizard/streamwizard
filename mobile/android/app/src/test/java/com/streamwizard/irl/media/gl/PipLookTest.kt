package com.streamwizard.irl.media.gl

import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.visibleRect
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-514: the small picture's place, crop, turn and mask, one geometry for the phone and the stream. */
class PipLookTest {
    private val eps = 1e-4f
    private val aspect = 16f / 9f

    private fun rect(look: PipLook) = visibleRect(pipOverlay(look, aspect), aspect)

    @Test
    fun `an old corner and size draw the same rectangle as before`() {
        val m = PipLayout.MARGIN
        for (corner in PipCorner.entries) for (size in PipSize.entries) {
            val f = size.fraction
            val left = if (corner.left) m else 1f - m - f
            val top = if (corner.top) m else 1f - m - f
            val r = rect(PipLook.of(corner, size))
            assertEquals("$corner $size", left, r.left, eps)
            assertEquals(top, r.top, eps)
            assertEquals(left + f, r.right, eps)
            assertEquals(top + f, r.bottom, eps)
        }
    }

    @Test
    fun `a plain look is the old quad, no mask`() {
        val look = PipLook.of(PipCorner.TOP_LEFT, PipSize.MEDIUM)
        val g = pipGeometry(look, 1920, 1080, PipCrop(0.1f, 0f))
        assertNull(g.mask)
        assertArrayEquals(pipQuad(rect(look), PipCrop(0.1f, 0f)), g.quad, eps)
    }

    @Test
    fun `a square shape is square in pixels`() {
        val r = rect(PipLook(OverlayPlacement(0.5f, 0.5f, 0.5f), PipShape.CIRCLE))
        assertEquals((r.right - r.left) * 1920, (r.bottom - r.top) * 1080, 0.5f)
        assertEquals(0.5f, r.bottom - r.top, eps)
    }

    @Test
    fun `the crop cuts the texture inside the base crop, mirrored swaps left and right`() {
        val look = PipLook(OverlayPlacement(0.5f, 0.5f, 0.5f, cropLeft = 0.25f, cropTop = 0.5f))
        val q = pipGeometry(look, 1000, 1000, PipCrop(0.1f, 0f)).quad
        // u: 0.1 + 0.8 * 0.25 on the left, 0.9 on the right; v: top cut to 0.5, bottom 0.
        assertArrayEquals(floatArrayOf(0.3f, 0f, 0.9f, 0f, 0.3f, 0.5f, 0.9f, 0.5f), floatArrayOf(q[2], q[3], q[6], q[7], q[10], q[11], q[14], q[15]), eps)
        val m = pipGeometry(look, 1000, 1000, PipCrop(0.1f, 0f), mirror = true).quad
        assertEquals(0.9f, m[2], eps)
        assertEquals(0.3f, m[6], eps)
    }

    @Test
    fun `a quarter turn turns the corners clockwise about the centre`() {
        // Square output, a 0.5 x 0.5 square in the middle (aspect 1: the page is square too).
        val look = PipLook(OverlayPlacement(0.5f, 0.5f, 0.5f, rotation = 90f))
        val q = pipGeometry(look, 1000, 1000, PipCrop.NONE).quad
        // The picture's top left (device -0.5, 0.5) lands top right (0.5, 0.5).
        assertEquals(0.5f, q[8], eps)
        assertEquals(0.5f, q[9], eps)
        // Its bottom left (-0.5, -0.5) lands top left (-0.5, 0.5).
        assertEquals(-0.5f, q[0], eps)
        assertEquals(0.5f, q[1], eps)
    }

    @Test
    fun `the mask is in GL pixels, y up, with the shape's radius and the border's width`() {
        val look = PipLook(OverlayPlacement(0.25f, 0.25f, 0.25f, opacity = 0.5f), PipShape.ROUNDED, 0xFFFAFAFA, 0.01f)
        val m = pipGeometry(look, 1920, 1080, PipCrop.NONE).mask!!
        assertEquals(480f, m.cx, 0.5f)
        assertEquals(1080f * 0.75f, m.cy, 0.5f)
        assertEquals(1920f * 0.25f / 2f, m.halfW, 0.5f)
        assertEquals(1080f * 0.25f / 2f, m.halfH, 0.5f)
        assertEquals(PipShape.ROUNDED.radius * 2f * m.halfH, m.radius, 0.01f)
        assertEquals(10.8f, m.border, 0.01f)
        assertEquals(0.5f, m.opacity, eps)
        assertEquals(1f, m.cos, eps)
    }

    @Test
    fun `the border width is clamped, NaN is the default`() {
        assertEquals(PipLook.MAX_BORDER_WIDTH, PipLook(borderWidth = 1f).clamped().borderWidth, eps)
        assertEquals(PipLook.DEFAULT_BORDER_WIDTH, PipLook(borderWidth = Float.NaN).clamped().borderWidth, eps)
    }

    @Test
    fun `SWIRL-515 corner radius - the shape's own until set, clamped, the circle always round`() {
        assertEquals(PipShape.ROUNDED.radius, PipLook(shape = PipShape.ROUNDED).radius, eps)
        assertEquals(0f, PipLook().radius, eps)
        assertEquals(0.2f, PipLook(shape = PipShape.SQUARE_CORNERS, cornerRadius = 0.2f).radius, eps)
        assertEquals(PipLook.MAX_RADIUS, PipLook(cornerRadius = 3f).radius, eps)
        assertEquals(0f, PipLook(shape = PipShape.ROUNDED, cornerRadius = -1f).radius, eps)
        assertEquals(PipShape.ROUNDED.radius, PipLook(shape = PipShape.ROUNDED, cornerRadius = Float.NaN).radius, eps)
        assertEquals(PipLook.MAX_RADIUS, PipLook(shape = PipShape.CIRCLE, cornerRadius = 0f).radius, eps)
        assertEquals(PipLook.MAX_RADIUS, PipLook(cornerRadius = 0.9f).clamped().cornerRadius!!, eps)
        assertNull(PipLook(cornerRadius = Float.NaN).clamped().cornerRadius)
    }

    @Test
    fun `SWIRL-515 the mask takes the set corner radius, sharp corners with nothing else stay a plain quad`() {
        val look = PipLook(OverlayPlacement(0.5f, 0.5f, 0.5f), PipShape.SQUARE_CORNERS, cornerRadius = 0.2f)
        val m = pipGeometry(look, 1920, 1080, PipCrop.NONE).mask!!
        assertEquals(0.2f * 2f * m.halfH, m.radius, 0.01f)
        assertNull(pipGeometry(look.copy(cornerRadius = 0f), 1920, 1080, PipCrop.NONE).mask)
        assertNull(pipGeometry(PipLook(shape = PipShape.ROUNDED, cornerRadius = 0f), 1920, 1080, PipCrop.NONE).mask)
    }
}
