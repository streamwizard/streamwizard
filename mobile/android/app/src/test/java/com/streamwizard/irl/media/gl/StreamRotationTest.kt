package com.streamwizard.irl.media.gl

import android.view.Surface
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamRotationTest {

    @Test
    fun `keyframe only when the turn changes, never on the first frame`() {
        assertFalse(rotationChanged(null, 180))
        assertFalse(rotationChanged(0, 0))
        assertTrue(rotationChanged(0, 180))
        assertTrue(rotationChanged(180, 0))
    }

    @Test
    fun `pinned rotation keeps the first value while pinned and clears when the pin ends`() {
        assertNull(pinnedRotation(null, pin = false, rotation = Surface.ROTATION_90))
        assertEquals(Surface.ROTATION_270, pinnedRotation(null, pin = true, rotation = Surface.ROTATION_270))
        assertEquals(Surface.ROTATION_270, pinnedRotation(Surface.ROTATION_270, pin = true, rotation = Surface.ROTATION_90))
        assertNull(pinnedRotation(null, pin = true, rotation = Surface.ROTATION_0))
        assertNull(pinnedRotation(null, pin = true, rotation = Surface.ROTATION_180))
        assertNull(pinnedRotation(Surface.ROTATION_270, pin = false, rotation = Surface.ROTATION_90))
    }

    @Test
    fun `back camera, sensor 90 - upright at ROTATION_90, turned at ROTATION_270`() {
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_0, 90, frontFacing = false))
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_90, 90, frontFacing = false))
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_180, 90, frontFacing = false))
        assertEquals(180, streamRotationDegrees(Surface.ROTATION_270, 90, frontFacing = false))
    }

    @Test
    fun `front camera, sensor 270 - upright at ROTATION_90, turned at ROTATION_270`() {
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_0, 270, frontFacing = true))
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_90, 270, frontFacing = true))
        assertEquals(0, streamRotationDegrees(Surface.ROTATION_180, 270, frontFacing = true))
        assertEquals(180, streamRotationDegrees(Surface.ROTATION_270, 270, frontFacing = true))
    }

    // GLConsumer's matrices as affine maps on texture coordinates.
    private class Affine(val a: Float, val b: Float, val c: Float, val d: Float, val tx: Float, val ty: Float) {
        operator fun times(o: Affine) = Affine(
            a * o.a + b * o.c, a * o.b + b * o.d, c * o.a + d * o.c, c * o.b + d * o.d,
            a * o.tx + b * o.ty + tx, c * o.tx + d * o.ty + ty,
        )

        fun apply(s: Float, t: Float) = Pair(a * s + b * t + tx, c * s + d * t + ty)

        fun columnMajor() = floatArrayOf(a, c, 0f, 0f, b, d, 0f, 0f, 0f, 0f, 1f, 0f, tx, ty, 0f, 1f)
    }

    private val identity = Affine(1f, 0f, 0f, 1f, 0f, 0f)
    private val flipH = Affine(-1f, 0f, 0f, 1f, 1f, 0f)
    private val flipV = Affine(1f, 0f, 0f, -1f, 0f, 1f)
    private val rot90 = Affine(0f, -1f, 1f, 0f, 1f, 0f)
    private val crop = Affine(0.98f, 0f, 0f, 0.96f, 0.01f, 0.02f)

    private fun apply(m: FloatArray, s: Float, t: Float) = Pair(m[0] * s + m[4] * t + m[12], m[1] * s + m[5] * t + m[13])

    private fun check(transform: Affine) {
        val st = (flipV * crop * transform).columnMajor()
        val raw = flipV * crop
        val upright = streamTextureMatrix(st, 0)
        val turned = streamTextureMatrix(st, 180)
        for ((s, t) in listOf(0f to 0f, 1f to 0f, 0f to 1f, 1f to 1f, 0.25f to 0.7f)) {
            val want = raw.apply(s, t)
            val got = apply(upright, s, t)
            assertEquals(want.first, got.first, 1e-5f)
            assertEquals(want.second, got.second, 1e-5f)
            val want180 = raw.apply(1 - s, 1 - t)
            val got180 = apply(turned, s, t)
            assertEquals(want180.first, got180.first, 1e-5f)
            assertEquals(want180.second, got180.second, 1e-5f)
        }
    }

    @Test
    fun `no buffer transform - raw picture, or turned 180`() = check(identity)

    @Test
    fun `ROT_90 buffer transform (back sensor 90) is taken out`() = check(rot90)

    @Test
    fun `ROT_270 buffer transform (front sensor 270) is taken out`() = check(flipH * flipV * rot90)

    @Test
    fun `mirrored ROT_270 is taken out too`() = check(flipV * rot90)

    @Test
    fun `ROT_180 is taken out`() = check(flipH * flipV)
}
