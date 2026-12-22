package com.streamwizard.irl.overlay

import com.streamwizard.irl.media.gl.PipRect
import com.streamwizard.irl.media.gl.overlayFitRect
import kotlinx.serialization.Serializable

/**
 * Where an overlay sits in the video frame (SWIRL-65), the same on the phone and in the stream:
 * the centre ([cx], [cy]) of what shows of it, in fractions of the frame, and its size, [scale] 1
 * being the fitted size ([overlayFitRect]), aspect kept. SWIRL-513: the crop cuts a fraction of
 * the page off each edge, [opacity] makes it see-through, [rotation] turns what shows (degrees,
 * clockwise) about ([cx], [cy]). Old saves have none of these: no crop, solid, upright. Read
 * through [clamped]: saved JSON may hold anything.
 */
@Serializable
data class OverlayPlacement(
    val cx: Float = 0.5f,
    val cy: Float = 0.5f,
    val scale: Float = 1f,
    val cropLeft: Float = 0f,
    val cropTop: Float = 0f,
    val cropRight: Float = 0f,
    val cropBottom: Float = 0f,
    val opacity: Float = 1f,
    val rotation: Float = 0f,
) {
    /**
     * [scale] [MIN_SCALE]..1, the centre on the frame (so part of the overlay stays on it), at
     * least [MIN_VISIBLE] of the page left after the crop on each axis, [opacity]
     * [MIN_OPACITY]..1, [rotation] 0 until 360; NaN as the default.
     */
    fun clamped(): OverlayPlacement {
        val l = cropLeft.clampOr(0f, MAX_CROP, 0f)
        val t = cropTop.clampOr(0f, MAX_CROP, 0f)
        return OverlayPlacement(
            cx.clampOr(0f, 1f, 0.5f),
            cy.clampOr(0f, 1f, 0.5f),
            scale.clampOr(MIN_SCALE, 1f, 1f),
            l,
            t,
            cropRight.clampOr(0f, MAX_CROP - l, 0f),
            cropBottom.clampOr(0f, MAX_CROP - t, 0f),
            opacity.clampOr(MIN_OPACITY, 1f, 1f),
            if (rotation.isFinite()) (rotation % 360f + 360f) % 360f else 0f,
        )
    }

    companion object {
        const val MIN_SCALE = 0.1f
        const val MIN_OPACITY = 0.1f
        const val MIN_VISIBLE = 0.1f
        const val MAX_CROP = 1f - MIN_VISIBLE
    }
}

private fun Float.clampOr(lo: Float, hi: Float, default: Float) = if (isNaN()) default else coerceIn(lo, hi)

/**
 * [overlay]'s whole page in a frame of [frameAspect] (width / height), in fractions of the frame,
 * before the crop and the turn; one function for the phone and the stream, so viewers get what
 * the phone shows. No placement: the fitted, centred look from before SWIRL-65.
 */
fun placementRect(overlay: Overlay, frameAspect: Float): PipRect {
    val fit = overlayFitRect(overlay.width, overlay.height, frameAspect)
    val p = overlay.placement?.clamped() ?: return fit
    val w = (fit.right - fit.left) * p.scale
    val h = (fit.bottom - fit.top) * p.scale
    // (cx, cy) is the centre of what the crop leaves, so the page's own centre sits off it.
    val x = p.cx - w * (p.cropLeft - p.cropRight) / 2f
    val y = p.cy - h * (p.cropTop - p.cropBottom) / 2f
    return PipRect(x - w / 2f, y - h / 2f, x + w / 2f, y + h / 2f)
}

/** What the crop leaves of [overlay]'s page (SWIRL-513), in fractions of the frame, not turned; centred on (cx, cy). */
fun visibleRect(overlay: Overlay, frameAspect: Float): PipRect {
    val r = placementRect(overlay, frameAspect)
    val p = overlay.placement?.clamped() ?: return r
    val w = r.right - r.left
    val h = r.bottom - r.top
    return PipRect(r.left + w * p.cropLeft, r.top + h * p.cropTop, r.right - w * p.cropRight, r.bottom - h * p.cropBottom)
}
