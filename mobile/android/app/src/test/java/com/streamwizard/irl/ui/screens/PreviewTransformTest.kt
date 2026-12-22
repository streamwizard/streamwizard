package com.streamwizard.irl.ui.screens

import android.view.Surface
import org.junit.Assert.assertArrayEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Where the view's top-left and bottom-right content lands after [previewTransform] (SWIRL-107). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PreviewTransformTest {
    private val w = 1600
    private val h = 900

    private fun corners(rotation: Int, upsideDown: Boolean): FloatArray {
        val pts = floatArrayOf(0f, 0f, w.toFloat(), h.toFloat())
        previewTransform(w, h, rotation, upsideDown).mapPoints(pts)
        return pts
    }

    private fun assertCorners(expected: FloatArray, actual: FloatArray) = assertArrayEquals(expected, actual, 0.5f)

    @Test
    fun `natural orientation is left alone, upside down is a half turn`() {
        assertCorners(floatArrayOf(0f, 0f, 1600f, 900f), corners(Surface.ROTATION_0, upsideDown = false))
        assertCorners(floatArrayOf(1600f, 900f, 0f, 0f), corners(Surface.ROTATION_0, upsideDown = true))
    }

    @Test
    fun `a 180 display turn and an upside-down buffer cancel out`() {
        assertCorners(floatArrayOf(1600f, 900f, 0f, 0f), corners(Surface.ROTATION_180, upsideDown = false))
        assertCorners(floatArrayOf(0f, 0f, 1600f, 900f), corners(Surface.ROTATION_180, upsideDown = true))
    }

    @Test
    fun `landscape turns a quarter and still fills the view, upside down on top`() {
        // ROTATION_90: scaled to swap the axes, turned -90 about the centre: top-left to bottom-left.
        assertCorners(floatArrayOf(0f, 900f, 1600f, 0f), corners(Surface.ROTATION_90, upsideDown = false))
        assertCorners(floatArrayOf(1600f, 0f, 0f, 900f), corners(Surface.ROTATION_90, upsideDown = true))
        // ROTATION_270: turned +90: top-left to top-right.
        assertCorners(floatArrayOf(1600f, 0f, 0f, 900f), corners(Surface.ROTATION_270, upsideDown = false))
        assertCorners(floatArrayOf(0f, 900f, 1600f, 0f), corners(Surface.ROTATION_270, upsideDown = true))
    }
}
