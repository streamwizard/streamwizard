package com.streamwizard.irl.media.gl

import android.view.Surface
import kotlin.math.abs
import kotlin.math.sign

/**
 * The turn (0 or 180) the GL stage gives the stream so it is upright in both landscape
 * directions (SWIRL-113). Frames come in sensor orientation; the Camera2 formula says how far the
 * picture must turn for [displayRotation] (`Surface.ROTATION_x`): back `(sensor - display)`,
 * front `(sensor + display)`. In landscape that is 0 or 180; a 180 turn is a rotation, not a
 * flip, so an unmirrored front stream stays unmirrored. Portrait (90/270) is not streamed: 0.
 */
fun streamRotationDegrees(displayRotation: Int, sensorOrientation: Int, frontFacing: Boolean): Int {
    val display = when (displayRotation) {
        Surface.ROTATION_90 -> 90
        Surface.ROTATION_180 -> 180
        Surface.ROTATION_270 -> 270
        else -> 0
    }
    val turn = if (frontFacing) (sensorOrientation + display) % 360 else (sensorOrientation - display + 360) % 360
    return if (turn == 180) 180 else 0
}

/** A frame turned otherwise than the last drawn one (not the first frame): the encoder needs a keyframe. */
fun rotationChanged(lastDegrees: Int?, degrees: Int): Boolean = lastDegrees != null && lastDegrees != degrees

/** Orientation lock (SWIRL-113): the display rotation the stream is pinned to, kept while [pin]. */
fun pinnedRotation(saved: Int?, pin: Boolean, rotation: Int): Int? =
    // Only a landscape side is saved: a portrait value seen mid-turn would lock the wrong side.
    if (pin) saved ?: rotation.takeIf { it == Surface.ROTATION_90 || it == Surface.ROTATION_270 } else null

/**
 * The texture matrix (column-major 4x4) the GL stage draws with: SurfaceTexture's [st] without
 * the buffer transform, then turned [degrees] (0 or 180) about the centre.
 *
 * The camera tags its buffers with a transform that makes them upright in the phone's natural
 * (portrait) orientation; a TextureView preview uses it, MediaCodec ignores it. The stream keeps
 * what the encoder got before the GL stage (sensor orientation), so the transform comes out.
 * GLConsumer builds `st = flipV * crop * transform`; flipV and crop are diagonal, so the
 * transform (a signed permutation on the unit square) is read off the signs of the linear part.
 */
fun streamTextureMatrix(st: FloatArray, degrees: Int): FloatArray {
    val m = floatArrayOf(st[0], st[4], st[1], st[5]) // row-major 2x2: m00 m01 m10 m11
    val tx = st[12]
    val ty = st[13]
    // X's rows: row 0 has M's row-0 signs, row 1 the negated row-1 signs (flipV).
    val p = FloatArray(4)
    val o = FloatArray(2)
    for (row in 0..1) {
        val a = m[row * 2] * if (row == 0) 1f else -1f
        val b = m[row * 2 + 1] * if (row == 0) 1f else -1f
        val col = if (abs(a) >= abs(b)) 0 else 1
        val s = (if (col == 0) a else b).sign
        p[row * 2 + col] = s
        if (s < 0) o[row] = 1f
    }
    // M' = M ∘ X⁻¹, X⁻¹(q) = Pᵀ(q - o); Pᵀ of a signed permutation is its inverse.
    val pt = floatArrayOf(p[0], p[2], p[1], p[3])
    val l = mul(m, pt)
    var lx = tx - (l[0] * o[0] + l[1] * o[1])
    var ly = ty - (l[2] * o[0] + l[3] * o[1])
    if (degrees == 180) {
        // F(q) = M'(1 - q)
        lx += l[0] + l[1]
        ly += l[2] + l[3]
        for (i in 0..3) l[i] = -l[i]
    }
    return floatArrayOf(l[0], l[2], 0f, 0f, l[1], l[3], 0f, 0f, 0f, 0f, 1f, 0f, lx, ly, 0f, 1f)
}

private fun mul(a: FloatArray, b: FloatArray) = floatArrayOf(
    a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
)
