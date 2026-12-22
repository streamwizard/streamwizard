package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.geometry.Rect

/*
 * Where the switcher line goes (SWIRL-491), from the bounds of the live view's parts (root px).
 * Pure: the layer measures, this decides. First choice above the chat, when the whole line fits
 * there; else right of the bottom-left column, bottom-aligned with the links plate, as far as the
 * parts fit; no room for the title anywhere: nothing.
 */

/** A spot for the plate: its left and bottom edge (it grows upward), the width it may take and the height up to what is above it. */
internal data class SwitcherSpot(val left: Float, val bottom: Float, val width: Float, val height: Float)

internal enum class SwitcherPlace { ABOVE_CHAT, BESIDE_CHAT }

/** The plate's parts' heights at one width (px); null: the line has no such part. */
internal data class PartHeights(val title: Float, val button: Float?, val detail: Float?)

/** Which parts of the plate show. */
internal data class PlateParts(val title: Boolean, val button: Boolean, val detail: Boolean) {
    val count: Int get() = listOf(title, button, detail).count { it }

    companion object {
        val ALL = PlateParts(true, true, true)
        val NONE = PlateParts(false, false, false)
    }
}

/** Title first, then the button, then the detail, while they fit in [room] with the plate's padding; no title: none. */
internal fun fitParts(h: PartHeights, room: Float, padV: Float, gap: Float): PlateParts {
    var used = 2 * padV + h.title
    if (used > room) return PlateParts.NONE
    fun fits(part: Float?) = part != null && used + gap + part <= room && run {
        used += gap + part
        true
    }
    val button = fits(h.button)
    val detail = fits(h.detail)
    return PlateParts(true, button, detail)
}

/** Above the bottom-left column, up to the top-left plates, at most [maxWidth] and clear of the rail and a right-hand chat. */
internal fun aboveChatSpot(rects: Map<String, Rect>, gap: Float, maxWidth: Float): SwitcherSpot? {
    val column = rects[SwitcherMark.COLUMN] ?: return null
    val top = rects[SwitcherMark.STATUS]?.bottom ?: return null
    val bottom = column.top - gap
    val right = listOfNotNull(rects[SwitcherMark.RAIL], rects[SwitcherMark.CHAT_RIGHT])
        .filter { it.top < bottom && it.bottom > top }
        .fold(column.left + maxWidth) { r, o -> if (o.left > column.left) minOf(r, o.left - gap) else r }
    return SwitcherSpot(column.left, bottom, (right - column.left).coerceAtLeast(0f), (bottom - top).coerceAtLeast(0f))
}

/**
 * Right of the bottom-left column, at most [maxWidth] and left of the rail; lowest first: on the
 * links plate's bottom, else above whatever is in the way there (mic meter, unlock control, the
 * rail's hint, a right-hand chat), up to the top row. None narrower than [minWidth].
 */
internal fun besideChatSpots(rects: Map<String, Rect>, screenRight: Float, gap: Float, maxWidth: Float, minWidth: Float): List<SwitcherSpot> {
    val column = rects[SwitcherMark.COLUMN] ?: return emptyList()
    val top = (rects[SwitcherMark.TOP_ROW] ?: return emptyList()).bottom + gap
    val left = column.right + gap
    val right = minOf(left + maxWidth, (rects[SwitcherMark.RAIL]?.left ?: screenRight) - gap)
    if (right - left < minWidth) return emptyList()
    val parts = listOf(SwitcherMark.HINT, SwitcherMark.CHAT_RIGHT, SwitcherMark.MIC, SwitcherMark.UNLOCK).mapNotNull { rects[it] }
    // The full width first; then narrower, ending left of something in the way, for more height.
    val rights = listOf(right) + parts.map { it.left - gap }.filter { it - left >= minWidth && it < right }.sortedDescending()
    return rights.distinct().flatMap { r -> spotsUpTo(column.bottom, top, left, r, parts.filter { it.left < r && it.right > left }, gap) }
}

private fun spotsUpTo(bottom: Float, top: Float, left: Float, right: Float, inWay: List<Rect>, gap: Float): List<SwitcherSpot> =
    (listOf(bottom) + inWay.map { it.top - gap })
        .filter { it > top }
        .distinct()
        .sortedDescending()
        // Not inside something, nor within the gap under it.
        .filter { b -> inWay.none { it.top < b && it.bottom + gap > b } }
        .map { b ->
            val ceiling = inWay.filter { it.bottom + gap <= b }.maxOfOrNull { it.bottom + gap } ?: top
            SwitcherSpot(left, b, right - left, b - maxOf(top, ceiling))
        }

/** Above the chat when everything [wanted] fits there; else beside it when it shows at least as much; else what shows the title. */
internal fun choosePlace(above: PlateParts?, beside: PlateParts?, wanted: Int): SwitcherPlace? = when {
    above != null && above.title && above.count >= wanted -> SwitcherPlace.ABOVE_CHAT
    beside != null && beside.title && beside.count >= (above?.count ?: 0) -> SwitcherPlace.BESIDE_CHAT
    above?.title == true -> SwitcherPlace.ABOVE_CHAT
    else -> null
}
