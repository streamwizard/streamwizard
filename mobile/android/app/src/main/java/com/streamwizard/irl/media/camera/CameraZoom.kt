package com.streamwizard.irl.media.camera

import kotlin.math.roundToInt

/** How a camera zooms (SWIRL-108). */
enum class ZoomMethod {
    /** `CONTROL_ZOOM_RATIO` over `CONTROL_ZOOM_RATIO_RANGE` (API 30+); a logical camera changes lens itself. */
    RATIO,

    /** `SCALER_CROP_REGION`, a centred crop of the active array, 1 to `SCALER_AVAILABLE_MAX_DIGITAL_ZOOM`. */
    CROP,

    /** Neither: the camera has no zoom. */
    NONE,
}

/** A camera's zoom: method and the factors it accepts. */
data class ZoomSupport(val method: ZoomMethod, val range: ZoomRange) {
    val canZoom: Boolean get() = method != ZoomMethod.NONE && range.upper > range.lower

    /** [zoom] within [range]; NaN or infinite becomes 1 within the range. */
    fun clamp(zoom: Float): Float = (if (zoom.isFinite()) zoom else 1f).coerceIn(range.lower, range.upper)

    companion object {
        val NONE = ZoomSupport(ZoomMethod.NONE, ZoomRange(1f, 1f))
    }
}

/**
 * The zoom a camera offers (SWIRL-108): the zoom ratio range on API 30+ when the camera reports
 * one, else crop-region zoom up to its maximum digital zoom, else none.
 */
fun zoomSupport(sdkInt: Int, zoomRatioRange: ZoomRange?, maxDigitalZoom: Float): ZoomSupport = when {
    sdkInt >= 30 && zoomRatioRange != null && zoomRatioRange.upper > zoomRatioRange.lower ->
        ZoomSupport(ZoomMethod.RATIO, zoomRatioRange)
    maxDigitalZoom > 1f -> ZoomSupport(ZoomMethod.CROP, ZoomRange(1f, maxDigitalZoom))
    else -> ZoomSupport.NONE
}

fun CameraPlan.zoomSupport(sdkInt: Int): ZoomSupport = zoomSupport(sdkInt, zoomRatioRange, maxDigitalZoom)

/**
 * Pinch: the gesture's scale since the last event multiplies the zoom (so equal finger spreads
 * give equal steps on a log scale, over the whole range), clamped to it.
 */
fun pinchZoom(current: Float, scale: Float, support: ZoomSupport): Float {
    if (!support.canZoom || !scale.isFinite() || scale <= 0f) return support.clamp(current)
    return support.clamp(current * scale)
}

/** One volume-key press multiplies or divides the zoom by this. */
const val VOLUME_ZOOM_STEP = 1.2f

/** A held key repeats (about 20 times a second) with this smaller step, for a smooth zoom. */
const val VOLUME_ZOOM_REPEAT_STEP = 1.04f

/**
 * Volume keys (SWIRL-108): up zooms in, down out, by [VOLUME_ZOOM_STEP] per press and
 * [VOLUME_ZOOM_REPEAT_STEP] per key repeat, clamped to the range. Crossing 1x stops at 1x, so
 * the streamer can get back to it exactly.
 */
fun volumeZoom(current: Float, up: Boolean, repeat: Boolean, support: ZoomSupport): Float {
    if (!support.canZoom) return support.clamp(current)
    val step = if (repeat) VOLUME_ZOOM_REPEAT_STEP else VOLUME_ZOOM_STEP
    val next = if (up) current * step else current / step
    val crossesOne = (current < 1f && next > 1f) || (current > 1f && next < 1f)
    return support.clamp(if (crossesOne) 1f else next)
}

/** A crop rectangle in active-array coordinates (`SCALER_CROP_REGION`). */
data class CropRect(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width get() = right - left
    val height get() = bottom - top
}

/**
 * Crop zoom: the centred part of the active array that is 1/[zoom] of its width and height
 * (zoom 1 or less: the whole array). The camera scales it to the output size.
 */
fun cropRegion(activeWidth: Int, activeHeight: Int, zoom: Float): CropRect {
    val z = if (zoom.isFinite()) zoom.coerceAtLeast(1f) else 1f
    val w = (activeWidth / z).roundToInt().coerceIn(1, activeWidth.coerceAtLeast(1))
    val h = (activeHeight / z).roundToInt().coerceIn(1, activeHeight.coerceAtLeast(1))
    val left = (activeWidth - w) / 2
    val top = (activeHeight - h) / 2
    return CropRect(left, top, left + w, top + h)
}

/** "0.6x", "1.0x", "2.4x", "12x". */
fun formatZoom(zoom: Float): String =
    if (zoom >= 10f) "${zoom.roundToInt()}x" else "${(zoom * 10).roundToInt() / 10}.${(zoom * 10).roundToInt() % 10}x"
