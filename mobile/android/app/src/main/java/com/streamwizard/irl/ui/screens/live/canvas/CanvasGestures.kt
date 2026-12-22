package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateRotation
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.overlay.Overlay
import kotlin.math.abs

/** How close to a centre line or an edge a drag snaps to it. */
private val SNAP_DISTANCE = 12.dp

/** How close to an edge of the visible part a finger grabs it while cropping (half a 48 dp target). */
internal val GRAB_DISTANCE = 24.dp


/** A pinch counts once it changed the size by this much; until then a two-finger touch is still a tap. */
private const val PINCH_SLOP = 0.05f

/** A twist counts once it turned this far (degrees). */
private const val TWIST_SLOP = 8f

/** What a drag at ([x], [y]) acts on: the top item under the finger, else the [selected] one. */
internal fun touchTarget(list: List<Overlay>, x: Float, y: Float, aspect: Float, selected: String?): Overlay? =
    overlayAt(list, x, y, aspect) ?: list.firstOrNull { it.id == selected }

/**
 * SWIRL-515: the [selected] item when it was picked in Layers ([keep]) and is under the finger,
 * so an item covered by another can still be dragged; else null (the usual [touchTarget]).
 */
internal fun keptSelected(list: List<Overlay>, x: Float, y: Float, aspect: Float, selected: String?, keep: Boolean): Overlay? {
    if (!keep) return null
    val sel = list.firstOrNull { it.id == selected } ?: return null
    return sel.takeIf { overlayAt(listOf(it), x, y, aspect) != null }
}

/**
 * What a touch starting at ([x], [y]) acts on (SWIRL-515): a drag moves [target] (by its crop
 * [edges], or resizes it by its [corner]); [downSelect] is selected at once (a drag on a new item
 * picks it); a tap selects [tap].
 */
internal data class TouchPlan(val target: Overlay?, val downSelect: Overlay?, val tap: Overlay?, val edges: Int = 0, val corner: Int = 0)

/**
 * The plan for a touch at ([x], [y]) on [list] (drawn order, top last). While [cropping] an edge of
 * it within [grab] / [grabH] cuts that edge. Else a corner of the [selected] item resizes it, but
 * only where nothing else is on top or it was picked in Layers ([keep]): a corner never steals a
 * drag from the item above it. Else the usual move ([keptSelected], [touchTarget]).
 */
internal fun touchPlan(
    list: List<Overlay>,
    x: Float,
    y: Float,
    aspect: Float,
    selected: String?,
    keep: Boolean,
    cropping: String?,
    grab: Float,
    grabH: Float,
): TouchPlan {
    val cropTarget = list.firstOrNull { it.id == cropping }
    val edges = cropTarget?.let { edgesAt(it, x, y, aspect, grab, grabH) } ?: 0
    if (edges != 0) return TouchPlan(cropTarget, cropTarget, cropTarget, edges = edges)
    val top = overlayAt(list, x, y, aspect)
    val sel = list.firstOrNull { it.id == selected }
    val corner = if (cropTarget == null && sel != null && (top == null || top.id == sel.id || keep)) cornerAt(sel, x, y, aspect, grab, grabH) else 0
    if (corner != 0) return TouchPlan(sel, null, sel, corner = corner)
    val kept = keptSelected(list, x, y, aspect, selected, keep)
    return TouchPlan(kept ?: touchTarget(list, x, y, aspect, selected), top.takeIf { kept == null }, top)
}

/**
 * [shown]: the overlays as drawn (a drag in flight included). Tap: the top overlay under the
 * finger is selected, a tap on nothing clears it. While [cropping] (the selected one's id), a drag
 * that starts on an edge of it cuts that edge (a corner: both); [cropMirrored]: its picture is drawn
 * mirrored ([croppedBy]). Else a drag, pinch or two-finger
 * twist (past the slop) moves, resizes or turns the overlay under the finger, else the selected
 * one ([touchTarget]); while [keepSelected] (picked in Layers) a drag on the selected one moves
 * it, even under another. SWIRL-515: not cropping, a one-finger drag that starts on a corner of
 * the selected one resizes it about its centre ([resizedByCorner]; where it starts: [touchPlan]).
 * Each goes through [onDrag] with a placement, snapped while [snap]; [onDragEnd] when the fingers lift.
 */
internal fun Modifier.canvasGestures(
    aspect: Float,
    shown: () -> List<Overlay>,
    snap: () -> Boolean,
    selected: () -> String?,
    keepSelected: () -> Boolean,
    cropping: () -> String?,
    cropMirrored: () -> Boolean,
    onSelect: (String?) -> Unit,
    onDrag: (String, Snapped) -> Unit,
    onDragEnd: () -> Unit,
) = pointerInput(aspect) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        val w = size.width.toFloat().coerceAtLeast(1f)
        val h = size.height.toFloat().coerceAtLeast(1f)
        val list = shown()
        val x = down.position.x / w
        val y = down.position.y / h
        val grab = GRAB_DISTANCE.toPx()
        val plan = touchPlan(list, x, y, aspect, selected(), keepSelected(), cropping(), grab / w, grab / h)
        plan.downSelect?.let { onSelect(it.id) }
        val target = plan.target
        val edges = plan.edges
        var corner = plan.corner
        val tol = SNAP_DISTANCE.toPx()
        var raw = target?.placed
        val start = raw
        var started = false
        var pan = Offset.Zero
        var zoom = 1f
        var twist = 0f
        var turning = false
        // finally: a gesture cancelled mid-drag (the modifier restarted) still ends its drag, saved.
        try {
            while (true) {
                val event = awaitPointerEvent()
                if (event.changes.none { it.pressed }) break
                if (target == null || raw == null) continue
                val p = event.calculatePan()
                val z = event.calculateZoom()
                val t = event.calculateRotation()
                // Until the slop is passed the moves add up; from then on each event's own. A turn only
                // once the twist itself passed its slop: a pinch never tilts the overlay by the way.
                twist += t
                val turnBefore = turning
                turning = turning || abs(twist) > TWIST_SLOP
                val degrees = if (!turning) 0f else if (turnBefore) t else twist
                var move = p
                var scaleBy = z
                if (!started) {
                    // A second finger before the drag starts: a pinch or twist, not a corner.
                    if (corner != 0 && event.changes.count { it.pressed } > 1) corner = 0
                    pan += p
                    zoom *= z
                    started = pan.getDistance() > viewConfiguration.touchSlop || abs(zoom - 1f) > PINCH_SLOP || turning
                    if (!started) continue
                    move = pan
                    scaleBy = zoom
                }
                // A corner follows the first finger only, from where the gesture started.
                val finger = event.changes.firstOrNull { it.id == down.id }?.position
                raw = when {
                    edges != 0 -> croppedBy(target.copy(placement = raw), edges, move.x / w, move.y / h, aspect, cropMirrored())
                    corner != 0 && start != null -> finger?.let { resizedByCorner(start, x, y, it.x / w, it.y / h, aspect, grab / h) } ?: raw
                    else -> raw.movedBy(move.x / w, move.y / h, scaleBy, degrees)
                }
                onDrag(target.id, if (snap() && edges == 0 && corner == 0) snapPlacement(target, raw, aspect, tol / w, tol / h) else Snapped(raw))
                event.changes.forEach { if (it.positionChanged()) it.consume() }
            }
        } finally {
            if (started) onDragEnd()
        }
        // A tap still picks the top one under the finger.
        if (!started) onSelect(plan.tap?.id)
    }
}
