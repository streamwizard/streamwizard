package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.visibleRect
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * The layout canvas's frame on a screen (SWIRL-515): [width] x [height] (dp), centred, and where
 * the two rails go: left and right ([railsVertical]) on a landscape or square screen, else top
 * and bottom bars.
 */
internal data class FrameFit(val width: Float, val height: Float, val railsVertical: Boolean)

/**
 * The largest frame of [aspect] (width / height) on a [w] x [h] screen that still leaves [rail]
 * on both ends of the screen's long axis. A 16:9 frame on the S24 (832 x 384) already leaves
 * 74 each side: no shrink; a 16:10 tablet shrinks it a little.
 */
internal fun fitFrame(w: Float, h: Float, aspect: Float, rail: Float): FrameFit {
    val vertical = w >= h
    val roomW = if (vertical) w - 2 * rail else w
    val roomH = if (vertical) h else h - 2 * rail
    val fw = minOf(roomW, roomH * aspect).coerceAtLeast(0f)
    return FrameFit(fw, fw / aspect, vertical)
}

/**
 * Where a panel with no item selected goes (SWIRL-515): [size] (dp) in [area] (the room between
 * the rails, [railRoom]) less [PANEL_MARGIN], as close to its rail [button] as it goes.
 */
internal fun panelBeside(area: Rect, size: Size, button: Offset): Rect {
    val inner = area.deflate(PANEL_MARGIN)
    val w = minOf(size.width, inner.width).coerceAtLeast(0f)
    val h = minOf(size.height, inner.height).coerceAtLeast(0f)
    val x = (button.x - w / 2).coerceAtMost(inner.right - w).coerceAtLeast(inner.left)
    val y = (button.y - h / 2).coerceAtMost(inner.bottom - h).coerceAtLeast(inner.top)
    return Rect(Offset(x, y), Size(w, h))
}

/**
 * Where a tool's panel goes (SWIRL-515): a side drawer [width] wide, flush with the left or right
 * side of [area] ([railRoom] less [PANEL_MARGIN]) and its full height, its content scrolled when
 * taller. The side where it fits beside [item] (its [itemBounds], [PANEL_MARGIN] from it), the
 * right (next to the tool rail) when both do; in portrait that is only a tie-break. Neither: the
 * side with more room, over the item (never smaller: the user prefers a full panel to a cramped
 * one). [from]: a re-dock from that side (true: right), which tries the other side first.
 */
internal fun panelDock(area: Rect, item: Rect, width: Float, from: Boolean? = null): Rect {
    val inner = area.deflate(PANEL_MARGIN)
    val span = inner.width.coerceAtLeast(0f)
    val left = (item.left - PANEL_MARGIN - inner.left).coerceIn(0f, span)
    val right = (inner.right - item.right - PANEL_MARGIN).coerceIn(0f, span)
    val w = minOf(width, span)
    fun room(onRight: Boolean) = if (onRight) right else left
    val sides = if (from == null) listOf(true, false) else listOf(!from, from)
    val onRight = sides.firstOrNull { room(it) >= w } ?: (right >= left)
    val x = if (onRight) inner.right - w else inner.left
    return Rect(x, inner.top, x + w, inner.bottom)
}

/**
 * The open tool panel's place again when the item changed: [current] stays while it is still a
 * drawer of [area] and the item keeps clear of it (an edit in the panel never moves it). The item
 * on it: [panelDock] from its side, taken only when that clears the item, else [current] stays.
 * Not docked in [area] (none yet, or a new room): [panelDock] afresh.
 */
internal fun panelKeep(current: Rect?, area: Rect, item: Rect, width: Float): Rect {
    val inner = area.deflate(PANEL_MARGIN)
    if (current == null || current.top < inner.top - EDGE || current.bottom > inner.bottom + EDGE ||
        current.left < inner.left - EDGE || current.right > inner.right + EDGE ||
        (abs(current.left - inner.left) > EDGE && abs(current.right - inner.right) > EDGE)
    ) return panelDock(area, item, width)
    val near = item.inflate(PANEL_MARGIN / 2)
    if (!current.overlaps(near)) return current
    // An own edit that moves the item onto the panel (Reset position, Square to Wide) re-docks it too; fine for a tap.
    val next = panelDock(area, item, width, from = current.center.x > inner.center.x)
    return if (next.overlaps(near)) current else next
}

/** Float slack when checking a panel is still flush with the room's sides. */
private const val EDGE = 0.5f

/**
 * The room for panels on a [w] x [h] screen (dp): between the two rails out to their buttons'
 * inner side, the rails in a [gutter] each side, left and right when [vertical].
 */
internal fun railRoom(w: Float, h: Float, gutter: Float, vertical: Boolean): Rect {
    val band = gutter / 2 + RAIL_BUTTON.value / 2
    return if (vertical) Rect(band, 0f, w - band, h) else Rect(0f, band, w, h - band)
}

/** The centre (dp) of the rail button at [slot] on a [w] x [h] screen, the rails in a [gutter] each side. */
internal fun railButton(slot: RailSlot, w: Float, h: Float, gutter: Float, vertical: Boolean): Offset {
    val across = if (slot.end) (if (vertical) w else h) - gutter / 2 else gutter / 2
    val along = slot.centre(if (vertical) h else w)
    return if (vertical) Offset(across, along) else Offset(along, across)
}

/**
 * What the selected [o] covers in a [frame] (dp) of [aspect], for its panel to keep off: its
 * visible part turned about its centre ((cx, cy), as the stage and the hit test turn it), grown by
 * [grab] for the corner handles, and at the top also by [pill] for its name. [quarters]: also as
 * turned a quarter more (the Turn panel), so Turn 90° never lands the item on its own panel.
 */
internal fun itemBounds(o: Overlay, aspect: Float, frame: Rect, grab: Float, pill: Float, quarters: Boolean = false): Rect {
    val r = visibleRect(o, aspect)
    val p = o.placed
    val cx = frame.left + p.cx * frame.width
    val cy = frame.top + p.cy * frame.height
    val w = (r.right - r.left) * frame.width
    val h = (r.bottom - r.top) * frame.height
    val a = turnedBounds(cx, cy, w, h, p.rotation)
    // A quarter turn about the same centre: the same box with its sides swapped.
    val half = maxOf(a.width, a.height) / 2
    val t = if (quarters) Rect(cx - half, cy - half, cx + half, cy + half) else a
    return Rect(t.left - grab, t.top - grab - pill, t.right + grab, t.bottom + grab)
}

/** A [w] x [h] box centred at ([cx], [cy]) turned [degrees]: what it covers, upright. */
internal fun turnedBounds(cx: Float, cy: Float, w: Float, h: Float, degrees: Float): Rect {
    val a = Math.toRadians(degrees.toDouble())
    val c = abs(cos(a)).toFloat()
    val s = abs(sin(a)).toFloat()
    val hw = (w * c + h * s) / 2
    val hh = (w * s + h * c) / 2
    return Rect(cx - hw, cy - hh, cx + hw, cy + hh)
}

/** Between a panel and the item, the room's edges and its rails. */
internal const val PANEL_MARGIN = 8f
