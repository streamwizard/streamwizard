package com.streamwizard.irl.media.gl

import com.streamwizard.irl.media.camera.VideoSize
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-347: where the small picture lands and what each frame draws. */
class PipLayoutTest {
    private val eps = 1e-5f

    @Test
    fun `the quad is the rect in GL coordinates, y up`() {
        val quad = pipQuad(PipRect(0f, 0f, 0.5f, 0.25f))
        // bottom left, bottom right, top left, top right: x, y, u, v
        assertArrayEquals(floatArrayOf(-1f, 0.5f, 0f, 0f, 0f, 0.5f, 1f, 0f, -1f, 1f, 0f, 1f, 0f, 1f, 1f, 1f), quad, eps)
    }

    @Test
    fun `a 4 by 3 camera loses top and bottom in a 16 by 9 place, a wider one its sides`() {
        val crop = pipCrop(1440, 1080, 0, 16f / 9)
        assertEquals(0f, crop.u, eps)
        assertEquals((1f - (4f / 3) / (16f / 9)) / 2, crop.v, eps)
        assertEquals((1f - (16f / 9) / 2f) / 2, pipCrop(2000, 1000, 0, 16f / 9).u, eps)
        assertEquals(PipCrop.NONE, pipCrop(1280, 720, 180, 16f / 9))
    }

    @Test
    fun `a buffer turned a quarter is cropped on its turned sides`() {
        // 1280x720 turned 90: upright 9:16 in a 16:9 place, so top and bottom go.
        val crop = pipCrop(1280, 720, 90, 16f / 9)
        assertEquals(0f, crop.u, eps)
        assertEquals((1f - (9f / 16) / (16f / 9)) / 2, crop.v, eps)
    }

    @Test
    fun `the crop and the mirror only change the texture coordinates`() {
        val plain = pipQuad(FULL_RECT)
        val q = pipQuad(FULL_RECT, PipCrop(0.1f, 0.2f), mirror = true)
        for (corner in 0 until 4) {
            assertEquals(plain[corner * 4], q[corner * 4], eps)
            assertEquals(plain[corner * 4 + 1], q[corner * 4 + 1], eps)
        }
        // bottom left gets the right edge's u, bottom right the left edge's; v cut at both ends
        assertArrayEquals(floatArrayOf(0.9f, 0.2f), floatArrayOf(q[2], q[3]), eps)
        assertArrayEquals(floatArrayOf(0.1f, 0.2f), floatArrayOf(q[6], q[7]), eps)
        assertArrayEquals(floatArrayOf(0.9f, 0.8f), floatArrayOf(q[10], q[11]), eps)
    }

    @Test
    fun `the main input alone until the small one is ready and the main is past its dark check`() {
        val swapped = PipLayout(frontBig = true)
        assertEquals(PipDraw(bigIsMain = true, small = false), pipDraw(swapped, smallReady = false, checkingMainDark = false))
        assertEquals(PipDraw(bigIsMain = true, small = false), pipDraw(swapped, smallReady = true, checkingMainDark = true))
        assertEquals(PipDraw(bigIsMain = false, small = true), pipDraw(swapped, smallReady = true, checkingMainDark = false))
        assertEquals(PipDraw(bigIsMain = true, small = true), pipDraw(PipLayout(), smallReady = true, checkingMainDark = false))
    }

    @Test
    fun `a small camera that stops sending frames is dropped, a slow or a starting one is not`() {
        val ms = 1_000_000L
        // Heat step: 15 fps, 67 ms and two main frames between its frames.
        assertFalse(pipInputStale(ready = true, sinceFrameNs = 67 * ms, mainFramesSince = 2))
        assertFalse(pipInputStale(ready = true, sinceFrameNs = 1_000 * ms, mainFramesSince = 30))
        assertTrue(pipInputStale(ready = true, sinceFrameNs = 1_001 * ms, mainFramesSince = 30))
        // The GL thread was blocked: its waiting frame is latched within the next few main frames.
        assertFalse(pipInputStale(ready = true, sinceFrameNs = 3_000 * ms, mainFramesSince = 7))
        // Before its first picture the cameras are still opening.
        assertFalse(pipInputStale(ready = false, sinceFrameNs = 4_500 * ms, mainFramesSince = 135))
        assertTrue(pipInputStale(ready = false, sinceFrameNs = 5_001 * ms, mainFramesSince = 150))
    }

    @Test
    fun `unknown keys load the defaults`() {
        assertEquals(PipCorner.BOTTOM_RIGHT, PipCorner.fromKey("nope"))
        assertEquals(PipSize.MEDIUM, PipSize.fromKey(null))
        PipCorner.entries.forEach { assertEquals(it, PipCorner.fromKey(it.key)) }
    }

    private fun assertRect(expected: PipRect, actual: PipRect) {
        assertEquals(expected.left, actual.left, eps)
        assertEquals(expected.top, actual.top, eps)
        assertEquals(expected.right, actual.right, eps)
        assertEquals(expected.bottom, actual.bottom, eps)
    }

    @Test
    fun `an overlay of the stream's aspect fills the frame`() {
        assertEquals(FULL_RECT, overlayFitRect(1920, 1080, 1280f / 720f))
        assertRect(FULL_RECT, overlayFitRect(1280, 720, 16f / 9f))
    }

    @Test
    fun `a wider overlay gets bars top and bottom, centred`() {
        // 32:9 into 16:9: half the height.
        assertRect(PipRect(0f, 0.25f, 1f, 0.75f), overlayFitRect(3840, 1080, 16f / 9f))
    }

    @Test
    fun `a taller overlay gets bars left and right, centred`() {
        // 1:1 into 16:9: 9/16 of the width.
        val w = 9f / 16f
        assertRect(PipRect((1f - w) / 2f, 0f, (1f + w) / 2f, 1f), overlayFitRect(1080, 1080, 16f / 9f))
        // Portrait 9:16 into 16:9.
        val p = (9f / 16f) / (16f / 9f)
        assertRect(PipRect((1f - p) / 2f, 0f, (1f + p) / 2f, 1f), overlayFitRect(1080, 1920, 16f / 9f))
    }

    @Test
    fun `a broken size is the whole frame`() {
        assertEquals(FULL_RECT, overlayFitRect(0, 1080, 16f / 9f))
        assertEquals(FULL_RECT, overlayFitRect(1920, 1080, 0f))
    }

    @Test
    fun `the overlay input is the frame, scaled down to the cap's pixels, never up (SWIRL-65)`() {
        val cap = VideoSize(1920, 1080)
        assertEquals(VideoSize(1280, 720), overlayInputSize(VideoSize(1280, 720), cap))
        assertEquals(VideoSize(1920, 1080), overlayInputSize(VideoSize(1920, 1080), cap))
        assertEquals(VideoSize(1920, 1080), overlayInputSize(VideoSize(3840, 2160), cap))
        // Portrait keeps its aspect at the same pixel count.
        assertEquals(VideoSize(1080, 1920), overlayInputSize(VideoSize(2160, 3840), cap))
        assertEquals(VideoSize(0, 0), overlayInputSize(VideoSize(0, 0), cap))
    }
}
