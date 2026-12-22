package com.streamwizard.irl.ui.screens.live.canvas

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.placementRect
import com.streamwizard.irl.overlay.visibleRect
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

/** A placement while it is dragged, after snapping; [centreX] / [centreY]: on the frame's centre line (drawn as a guide). */
internal data class Snapped(val placement: OverlayPlacement, val centreX: Boolean = false, val centreY: Boolean = false)

/** [o]'s placement as drawn: none is the default (fitted, centred). */
internal val Overlay.placed: OverlayPlacement get() = placement?.clamped() ?: OverlayPlacement()

/**
 * ([x], [y]) (fractions of a frame of [aspect]) turned back by [o]'s rotation about its centre:
 * where it falls on the overlay before the turn. Turned in frame heights, so the turn is round.
 */
internal fun unturned(o: Overlay, x: Float, y: Float, aspect: Float): Pair<Float, Float> {
    val p = o.placed
    if (p.rotation == 0f) return x to y
    val (dx, dy) = turn((x - p.cx) * aspect, y - p.cy, -p.rotation)
    return p.cx + dx / aspect to p.cy + dy
}

/** ([x], [y]) turned [degrees] clockwise (y down) about the origin. */
internal fun turn(x: Float, y: Float, degrees: Float): Pair<Float, Float> {
    val a = Math.toRadians(degrees.toDouble())
    val c = cos(a).toFloat()
    val s = sin(a).toFloat()
    return x * c - y * s to x * s + y * c
}

/** The top overlay (the last drawn) whose visible part is at ([x], [y]), fractions of a frame of [aspect]; null: none there. */
internal fun overlayAt(shown: List<Overlay>, x: Float, y: Float, aspect: Float): Overlay? =
    shown.lastOrNull { o -> unturned(o, x, y, aspect).let { (ux, uy) -> visibleRect(o, aspect).contains(ux, uy) } }

/** [p] moved by ([dx], [dy]) frame fractions, its size times [zoom] and turned [degrees] more, about its centre; clamped. */
internal fun OverlayPlacement.movedBy(dx: Float, dy: Float, zoom: Float, degrees: Float = 0f) =
    copy(cx = cx + dx, cy = cy + dy, scale = scale * zoom, rotation = rotation + degrees).clamped()

/** One step of the Rotate button: on to the next quarter turn (from 46° to 90°; a hair under a quarter counts as on it). */
internal fun OverlayPlacement.nextQuarter() = copy(rotation = (floor((rotation + 0.5f) / 90f) + 1f) * 90f).clamped()

/** Edges of the visible part a crop drag moves; a corner is two. */
internal object Edge {
    const val LEFT = 1
    const val TOP = 2
    const val RIGHT = 4
    const val BOTTOM = 8
}

/**
 * The edges of [o]'s visible part within [grab] / [grabH] (frame fractions) of ([x], [y]), the
 * finger's place on the frame of [aspect]; 0: none. The overlay's turn is taken off first.
 */
internal fun edgesAt(o: Overlay, x: Float, y: Float, aspect: Float, grab: Float, grabH: Float): Int {
    val (ux, uy) = unturned(o, x, y, aspect)
    val v = visibleRect(o, aspect)
    // A small part: each edge grabs at most a third of it, so every edge and the middle (a move) stay reachable.
    val grabX = minOf(grab, (v.right - v.left) / 3f)
    val grabY = minOf(grabH, (v.bottom - v.top) / 3f)
    if (ux !in v.left - grabX..v.right + grabX || uy !in v.top - grabY..v.bottom + grabY) return 0
    var edges = 0
    if (abs(ux - v.left) <= grabX) edges = edges or Edge.LEFT else if (abs(ux - v.right) <= grabX) edges = edges or Edge.RIGHT
    if (abs(uy - v.top) <= grabY) edges = edges or Edge.TOP else if (abs(uy - v.bottom) <= grabY) edges = edges or Edge.BOTTOM
    return edges
}

/**
 * SWIRL-515: the corner of [o]'s visible part (two [Edge]s) within [grab] / [grabH] of ([x], [y]),
 * as [edgesAt] finds edges (turn taken off); 0: not on a corner. A part under three grabs on
 * either axis has no corners: all of it moves (a pinch still resizes it).
 */
internal fun cornerAt(o: Overlay, x: Float, y: Float, aspect: Float, grab: Float, grabH: Float): Int {
    val v = visibleRect(o, aspect)
    if (v.right - v.left < 3 * grab || v.bottom - v.top < 3 * grabH) return 0
    val e = edgesAt(o, x, y, aspect, grab, grabH)
    return if (e and (Edge.LEFT or Edge.RIGHT) != 0 && e and (Edge.TOP or Edge.BOTTOM) != 0) e else 0
}

/**
 * SWIRL-515: [start] resized by a corner drag from ([fromX], [fromY]) to ([x], [y]) (frame
 * fractions of a frame of [aspect]): about its centre, aspect kept, by the finger's distance to the
 * centre over where it started; clamped. That start distance is at least [minDist] (frame heights,
 * the grab): a finger that starts close to a small item's centre does not make it jump. The turn
 * needs nothing: it is about the same centre.
 */
internal fun resizedByCorner(start: OverlayPlacement, fromX: Float, fromY: Float, x: Float, y: Float, aspect: Float, minDist: Float): OverlayPlacement {
    val d0 = hypot((fromX - start.cx) * aspect, fromY - start.cy)
    val d = hypot((x - start.cx) * aspect, y - start.cy)
    val base = maxOf(d0, minDist)
    if (base <= 0f) return start.clamped()
    // The change of distance over the floored start: no jump at the first move, d / d0 when not floored.
    return start.copy(scale = start.scale * (1f + (d - d0) / base)).clamped()
}

/**
 * [o] with [edges] of its crop moved by the finger's ([dx], [dy]) (frame fractions, on screen),
 * clamped. The rest of the page stays where it is on screen: the centre of what shows moves with
 * the cut, turned as the overlay is. [mirrored]: its picture is drawn mirrored here (the front
 * camera, SWIRL-514) and the stream's left side shows on the right, so the cut is saved for the other side.
 */
internal fun croppedBy(o: Overlay, edges: Int, dx: Float, dy: Float, aspect: Float, mirrored: Boolean = false): OverlayPlacement {
    if (mirrored) return croppedBy(o.copy(placement = o.placed.cropSidesSwapped()), edges, dx, dy, aspect).cropSidesSwapped()
    val p = o.placed
    val page = placementRect(o, aspect)
    val pw = page.right - page.left
    val ph = page.bottom - page.top
    // The finger's move in the page's own (unturned) directions, in page fractions.
    val (mx, my) = turn(dx * aspect, dy, -p.rotation).let { (x, y) -> x / aspect / pw to y / ph }
    // The moved edge stops at the opposite one's limit; clamped() alone would cut the opposite crop instead.
    val max = OverlayPlacement.MAX_CROP
    val cut = p.copy(
        cropLeft = if (edges and Edge.LEFT != 0) (p.cropLeft + mx).coerceIn(0f, max - p.cropRight) else p.cropLeft,
        cropRight = if (edges and Edge.RIGHT != 0) (p.cropRight - mx).coerceIn(0f, max - p.cropLeft) else p.cropRight,
        cropTop = if (edges and Edge.TOP != 0) (p.cropTop + my).coerceIn(0f, max - p.cropBottom) else p.cropTop,
        cropBottom = if (edges and Edge.BOTTOM != 0) (p.cropBottom - my).coerceIn(0f, max - p.cropTop) else p.cropBottom,
    ).clamped()
    // The visible centre moves by half the change of each cut, before the turn; turned on screen.
    val sx = pw * ((cut.cropLeft - p.cropLeft) - (cut.cropRight - p.cropRight)) / 2f
    val sy = ph * ((cut.cropTop - p.cropTop) - (cut.cropBottom - p.cropBottom)) / 2f
    val (tx, ty) = turn(sx * aspect, sy, p.rotation)
    return cut.copy(cx = p.cx + tx / aspect, cy = p.cy + ty).clamped()
}

private fun OverlayPlacement.cropSidesSwapped(): OverlayPlacement = copy(cropLeft = cropRight, cropRight = cropLeft)

/**
 * [o] with no crop, its whole page where it is on screen now: the centre goes back from what
 * showed to the page's own centre (the shift [croppedBy] made, undone), turned as the overlay is.
 * Limit: (cx, cy) is clamped to the frame, so a crop that pushed the centre past an edge lost
 * that part; the page then comes back shifted by it. [mirrored]: as [croppedBy].
 * shortcut: a crop made with the other [mirrored] (cameras swapped since) comes back to the wrong
 * side, partly off the frame; Reset position fixes that. Save the mirror with the crop if it turns up.
 */
internal fun uncropped(o: Overlay, aspect: Float, mirrored: Boolean = false): OverlayPlacement {
    val p = if (mirrored) o.placed.cropSidesSwapped() else o.placed
    val page = placementRect(o, aspect)
    val sx = -(page.right - page.left) * (p.cropLeft - p.cropRight) / 2f
    val sy = -(page.bottom - page.top) * (p.cropTop - p.cropBottom) / 2f
    val (tx, ty) = turn(sx * aspect, sy, p.rotation)
    return p.copy(cx = p.cx + tx / aspect, cy = p.cy + ty, cropLeft = 0f, cropTop = 0f, cropRight = 0f, cropBottom = 0f).clamped()
}

/**
 * [raw] (the finger's placement for [overlay]) snapped, per axis, to the frame's centre line or
 * an edge of the frame when within [tolX] / [tolY] (frame fractions); the closest one wins. The
 * box that snaps is around the visible part as turned. A turn within [TURN_SNAP] degrees of a
 * quarter snaps to it. The caller keeps [raw] itself, so a snap never sticks: the finger moves on
 * from where it is.
 */
internal fun snapPlacement(overlay: Overlay, raw: OverlayPlacement, aspect: Float, tolX: Float, tolY: Float): Snapped {
    val p = raw.clamped()
    val quarter = (p.rotation / 90f).roundToInt() * 90f
    val turned = p.copy(rotation = if (abs(p.rotation - quarter) <= TURN_SNAP) quarter else p.rotation).clamped()
    val (hw, hh) = turnedHalf(overlay.copy(placement = turned), aspect)
    val (cx, onX) = snapAxis(turned.cx, hw, tolX)
    val (cy, onY) = snapAxis(turned.cy, hh, tolY)
    return Snapped(turned.copy(cx = cx, cy = cy).clamped(), onX, onY)
}

/** Half the width and height of the box around [o]'s visible part as turned, in frame fractions of a frame of [aspect]. */
internal fun turnedHalf(o: Overlay, aspect: Float): Pair<Float, Float> {
    val v = visibleRect(o, aspect)
    // In frame heights, so the turn is round.
    val b = turnedBounds(0f, 0f, (v.right - v.left) * aspect, v.bottom - v.top, o.placed.rotation)
    return b.right / aspect to b.bottom
}

/** A turn this close to a quarter (degrees) snaps to it while snapping is on. */
internal const val TURN_SNAP = 5f

/** The centre [c] of a box [half] wide each side: to the middle (true), or an edge to 0 or 1. */
private fun snapAxis(c: Float, half: Float, tol: Float): Pair<Float, Boolean> {
    val targets = listOf(0.5f to true, half to false, 1f - half to false)
    val (to, centre) = targets.minBy { abs(it.first - c) }
    return if (abs(to - c) <= tol) to to centre else c to false
}
