package com.streamwizard.irl.media.gl

import com.streamwizard.irl.media.camera.VideoSize
import kotlin.math.sqrt

/** Where the small picture of picture-in-picture sat before SWIRL-514 (SWIRL-347); read once to move an old save over ([PipLook.of]). */
enum class PipCorner(val key: String, val label: String) {
    TOP_LEFT("top_left", "Top left"),
    TOP_RIGHT("top_right", "Top right"),
    BOTTOM_LEFT("bottom_left", "Bottom left"),
    BOTTOM_RIGHT("bottom_right", "Bottom right"),
    ;

    val left: Boolean get() = this == TOP_LEFT || this == BOTTOM_LEFT
    val top: Boolean get() = this == TOP_LEFT || this == TOP_RIGHT

    companion object {
        fun fromKey(key: String?): PipCorner = entries.firstOrNull { it.key == key } ?: BOTTOM_RIGHT
    }
}

/** The small picture's width as a fraction of the stream's width before SWIRL-514; read once to move an old save over. */
enum class PipSize(val key: String, val label: String, val fraction: Float) {
    SMALL("small", "Small", 0.25f),
    MEDIUM("medium", "Medium", 0.33f),
    LARGE("large", "Large", 0.40f),
    ;

    companion object {
        fun fromKey(key: String?): PipSize = entries.firstOrNull { it.key == key } ?: MEDIUM
    }
}

/** A rectangle in fractions of the picture, origin top left, y down (as on the screen). */
data class PipRect(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    fun contains(x: Float, y: Float) = x in left..right && y in top..bottom
}

/**
 * How the stage composes the two cameras: [frontBig] draws the front (small-camera) input full
 * size and the back (timing) input small, per [look] (SWIRL-514). Immutable, so the GL thread
 * reads one whole layout per frame while any thread swaps it.
 */
data class PipLayout(val look: PipLook = PipLook(), val frontBig: Boolean = false) {
    companion object {
        /** Gap between the small picture and the stream's edges in the old corners (SWIRL-347), as a fraction of each side. */
        const val MARGIN = 0.03f
    }
}

/** What one stream frame draws: [bigIsMain] the back (timing) input full size; [small] the other one in the corner, if any. */
data class PipDraw(val bigIsMain: Boolean, val small: Boolean)

/**
 * The draw for a frame: without a ready small input (none, or no picture yet) the main input
 * alone, full size; while the main input's first frames are checked for black also the main
 * input alone (the check reads the drawn frame).
 */
fun pipDraw(layout: PipLayout, smallReady: Boolean, checkingMainDark: Boolean): PipDraw = when {
    !smallReady || checkingMainDark -> PipDraw(bigIsMain = true, small = false)
    else -> PipDraw(bigIsMain = !layout.frontBig, small = true)
}

/** A small input that showed a picture and then got no frame for this long has stalled. */
const val PIP_STALE_NS = 1_000_000_000L

/** Before its first picture: two camera opens and a session set-up come first (2 s each at most). */
const val PIP_FIRST_FRAME_NS = 5_000_000_000L

/** The main frames that must also have passed: after a blocked GL thread the small camera's waiting frame comes within a few. */
const val PIP_STALE_MAIN_FRAMES = 8

/**
 * The small camera stopped sending frames without an error (a stall in the camera provider):
 * drop it, or its last picture stays in the stream for good while the main camera's frames keep
 * the watchdog content. [sinceFrameNs] and [mainFramesSince]: since its newest frame, or since
 * it was added.
 */
fun pipInputStale(ready: Boolean, sinceFrameNs: Long, mainFramesSince: Int): Boolean =
    mainFramesSince >= PIP_STALE_MAIN_FRAMES && sinceFrameNs > if (ready) PIP_STALE_NS else PIP_FIRST_FRAME_NS

/** The whole picture. */
val FULL_RECT = PipRect(0f, 0f, 1f, 1f)

/** How much of a picture's width ([u]) or height ([v]) is cut off on each side, as a fraction. */
data class PipCrop(val u: Float, val v: Float) {
    companion object {
        val NONE = PipCrop(0f, 0f)
    }
}

/**
 * The centre crop that shows a [srcWidth] x [srcHeight] camera buffer, turned [degrees] for the
 * stream, in a place of [dstAspect] (width / height) without stretching it.
 */
fun pipCrop(srcWidth: Int, srcHeight: Int, degrees: Int, dstAspect: Float): PipCrop {
    if (srcWidth <= 0 || srcHeight <= 0 || dstAspect <= 0f) return PipCrop.NONE
    val src = if (degrees % 180 == 0) srcWidth.toFloat() / srcHeight else srcHeight.toFloat() / srcWidth
    return when {
        src > dstAspect -> PipCrop((1f - dstAspect / src) / 2f, 0f)
        src < dstAspect -> PipCrop(0f, (1f - src / dstAspect) / 2f)
        else -> PipCrop.NONE
    }
}

/**
 * Where a [width] x [height] web overlay sits in a stream frame of [streamAspect] (width / height),
 * SWIRL-358: as large as fits, aspect kept, centred (bars left and right, or top and bottom).
 */
fun overlayFitRect(width: Int, height: Int, streamAspect: Float): PipRect {
    if (width <= 0 || height <= 0 || streamAspect <= 0f) return FULL_RECT
    val page = width.toFloat() / height
    return when {
        page > streamAspect -> (streamAspect / page).let { h -> PipRect(0f, (1f - h) / 2f, 1f, (1f + h) / 2f) }
        page < streamAspect -> (page / streamAspect).let { w -> PipRect((1f - w) / 2f, 0f, (1f + w) / 2f, 1f) }
        else -> FULL_RECT
    }
}

/**
 * The overlays' input for a stream frame of [frame] pixels (SWIRL-65): the frame's aspect, scaled
 * down to at most [cap]'s pixel count (the software canvas is painted 15 times a second), never up.
 */
fun overlayInputSize(frame: VideoSize, cap: VideoSize): VideoSize {
    val pixels = frame.width.toLong() * frame.height
    val max = cap.width.toLong() * cap.height
    if (pixels <= 0 || pixels <= max) return frame
    val f = sqrt(max.toDouble() / pixels)
    return VideoSize((frame.width * f).toInt().coerceAtLeast(1), (frame.height * f).toInt().coerceAtLeast(1))
}

/**
 * [rect] as a GL triangle strip in normalized device coordinates (y up), x, y, u, v per corner:
 * the picture's texture coordinates cut by [crop], left and right swapped when [mirror] (a front
 * camera shown like a mirror, preview only).
 */
fun pipQuad(rect: PipRect, crop: PipCrop = PipCrop.NONE, mirror: Boolean = false): FloatArray {
    val x0 = rect.left * 2 - 1
    val x1 = rect.right * 2 - 1
    val y0 = 1 - rect.bottom * 2
    val y1 = 1 - rect.top * 2
    val ul = if (mirror) 1f - crop.u else crop.u
    val ur = if (mirror) crop.u else 1f - crop.u
    val vb = crop.v
    val vt = 1f - crop.v
    return floatArrayOf(x0, y0, ul, vb, x1, y0, ur, vb, x0, y1, ul, vt, x1, y1, ur, vt)
}
