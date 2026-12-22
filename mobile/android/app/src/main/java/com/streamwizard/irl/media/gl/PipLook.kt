package com.streamwizard.irl.media.gl

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.visibleRect
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.serialization.Serializable

/**
 * The small picture's outline (SWIRL-514). [square]: a 1:1 picture (the camera centre-cropped),
 * else the stream's shape. [radius]: corner radius as a fraction of the shown part's short side.
 */
enum class PipShape(val square: Boolean, val radius: Float) {
    SQUARE_CORNERS(false, 0f),
    ROUNDED(false, 0.12f),
    CIRCLE(true, 0.5f),
    ROUNDED_SQUARE(true, 0.12f),
}

/**
 * Where the small picture sits and how it looks (SWIRL-514), the same on the phone and in the
 * stream. [placement] as an overlay's (SWIRL-65/513): centre, size (1: the whole frame wide, or
 * a square the frame's height), crop, opacity, turn. [border]: 0xAARRGGBB, null none, drawn
 * inside the edge, [borderWidth] a fraction of the output's short side. [cornerRadius] (SWIRL-515):
 * the corners' radius as a fraction of the shown part's short side, null the shape's own (old
 * saves); the circle ignores it. Read through [clamped], draw with [radius].
 */
@Serializable
data class PipLook(
    val placement: OverlayPlacement = DEFAULT_PLACEMENT,
    val shape: PipShape = PipShape.SQUARE_CORNERS,
    val border: Long? = null,
    val borderWidth: Float = DEFAULT_BORDER_WIDTH,
    val cornerRadius: Float? = null,
) {
    /** The corner radius drawn: the circle's, else [cornerRadius] (0..[MAX_RADIUS]) or the shape's. */
    val radius: Float
        get() = if (shape == PipShape.CIRCLE) MAX_RADIUS else cornerRadius?.takeIf { !it.isNaN() }?.coerceIn(0f, MAX_RADIUS) ?: shape.radius

    fun clamped() = copy(
        placement = placement.clamped(),
        borderWidth = if (borderWidth.isNaN()) DEFAULT_BORDER_WIDTH else borderWidth.coerceIn(MIN_BORDER_WIDTH, MAX_BORDER_WIDTH),
        cornerRadius = cornerRadius?.takeIf { !it.isNaN() }?.coerceIn(0f, MAX_RADIUS),
    )

    companion object {
        const val DEFAULT_BORDER_WIDTH = 0.006f
        const val MIN_BORDER_WIDTH = 0.002f
        const val MAX_BORDER_WIDTH = 0.03f

        /** Fully round: half the short side. */
        const val MAX_RADIUS = 0.5f

        /** The place an old corner and size (SWIRL-347) drew: the same rectangle. */
        fun of(corner: PipCorner, size: PipSize): PipLook {
            val half = size.fraction / 2f
            val x = if (corner.left) PipLayout.MARGIN + half else 1f - PipLayout.MARGIN - half
            val y = if (corner.top) PipLayout.MARGIN + half else 1f - PipLayout.MARGIN - half
            return PipLook(OverlayPlacement(x, y, size.fraction))
        }

        private val DEFAULT_PLACEMENT = of(PipCorner.BOTTOM_RIGHT, PipSize.MEDIUM).placement
    }
}

/** The layout canvas's id for the small picture; never an overlay's (those are UUIDs). */
const val PIP_ID = "pip"

/**
 * The small picture as an overlay "page" in a frame of [aspect], so the canvas and the stage share
 * one geometry ([visibleRect]) with the overlays: the frame's shape (or a square) fitted, at [look]'s placement.
 */
fun pipOverlay(look: PipLook, aspect: Float): Overlay {
    val a = if (aspect > 0f) aspect else 16f / 9f
    val w = if (look.shape.square) PAGE else (PAGE * a).toInt()
    return Overlay(PIP_ID, OverlayKind.CUSTOM, "Picture-in-picture", "", w, PAGE, showOnPhone = true, inStream = true, placement = look.clamped().placement)
}

private const val PAGE = 10_000

/**
 * The shape mask of one small-picture draw, in output pixels (GL's, origin bottom left): centre,
 * half size of the shown part, its turn ([cos], [sin]), corner [radius], [border] width, colour and [opacity].
 */
data class PipMask(
    val cx: Float,
    val cy: Float,
    val halfW: Float,
    val halfH: Float,
    val cos: Float,
    val sin: Float,
    val radius: Float,
    val border: Float,
    val argb: Long,
    val opacity: Float,
)

/** One small-picture draw: [quad] as [pipQuad]'s, [mask] null when a plain quad does. */
class PipGeometry(val quad: FloatArray, val mask: PipMask?)

/**
 * [look]'s small picture in an output of [width] x [height] pixels: the shown part (after the
 * crop) turned about its centre, its texture coordinates cut first by [base] (the centre crop to
 * the frame's shape or a square) and then by the look's crop, left and right swapped when [mirror].
 */
fun pipGeometry(look: PipLook, width: Int, height: Int, base: PipCrop, mirror: Boolean = false): PipGeometry {
    val w = width.toFloat()
    val h = height.toFloat()
    val l = look.clamped()
    val p = l.placement
    val r = visibleRect(pipOverlay(l, w / h), w / h)
    val su = 1f - 2f * base.u
    val sv = 1f - 2f * base.v
    val u0 = base.u + su * p.cropLeft
    val u1 = 1f - base.u - su * p.cropRight
    val vt = 1f - base.v - sv * p.cropTop
    val vb = base.v + sv * p.cropBottom
    val ul = if (mirror) u1 else u0
    val ur = if (mirror) u0 else u1
    // Corners in pixels (y down), turned clockwise about the centre, then to device coordinates.
    val cx = p.cx * w
    val cy = p.cy * h
    val c = cos(Math.toRadians(p.rotation.toDouble())).toFloat()
    val s = sin(Math.toRadians(p.rotation.toDouble())).toFloat()
    val quad = FloatArray(16)
    val corners = arrayOf(r.left to r.bottom, r.right to r.bottom, r.left to r.top, r.right to r.top)
    val uvs = arrayOf(ul to vb, ur to vb, ul to vt, ur to vt)
    for (i in 0 until 4) {
        val dx = corners[i].first * w - cx
        val dy = corners[i].second * h - cy
        quad[i * 4] = (cx + dx * c - dy * s) / w * 2f - 1f
        quad[i * 4 + 1] = 1f - (cy + dx * s + dy * c) / h * 2f
        quad[i * 4 + 2] = uvs[i].first
        quad[i * 4 + 3] = uvs[i].second
    }
    val halfW = (r.right - r.left) * w / 2f
    val halfH = (r.bottom - r.top) * h / 2f
    val plain = l.radius == 0f && l.border == null && p.rotation == 0f && p.opacity >= 1f
    val mask = if (plain) {
        null
    } else {
        PipMask(
            cx = cx,
            cy = h - cy,
            halfW = halfW,
            halfH = halfH,
            cos = c,
            sin = s,
            radius = l.radius * 2f * minOf(halfW, halfH),
            border = if (l.border == null) 0f else minOf(l.borderWidth * minOf(w, h), minOf(halfW, halfH)),
            argb = l.border ?: 0L,
            opacity = p.opacity,
        )
    }
    return PipGeometry(quad, mask)
}
