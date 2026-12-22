package com.streamwizard.irl.ui.screens.live.canvas

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/*
 * The canvas's rails (SWIRL-515): every control sits in the black beside the 16:9 frame, icons
 * only. A button's name shows on a long press (tooltip) and to TalkBack. An open button is a
 * light fill with dark content, and its flyout shows over the frame: a tool's beside the selected
 * item, the others next to their button.
 */

/** What a rail button's flyout is; one open at a time. [tool]: an edit of the selected item, closed when the selection changes. */
internal enum class Flyout(val tool: Boolean) {
    LAYOUTS(false), ADD(false), LAYERS(false), SETTINGS(false),
    CROP(true), OPACITY(true), TURN(true), LOOK(true),
}

/**
 * A rail button. [name]: its tooltip and what TalkBack says ("Opacity 50%"); [state]: an extra
 * state word for TalkBack ("Round"). With a [flyout] a tap opens or closes it ([panel] its
 * content); else a tap runs [onClick] ([actionLabel]:
 * what TalkBack says it does; greyed and no tap when not [enabled]). [filled]: always the light fill (Done).
 */
internal class RailItem(
    val name: String,
    val icon: @Composable (Color) -> Unit,
    val flyout: Flyout? = null,
    val panel: (@Composable ColumnScope.() -> Unit)? = null,
    val state: String? = null,
    val filled: Boolean = false,
    val actionLabel: String? = null,
    val enabled: Boolean = true,
    val onClick: () -> Unit = {},
)

/** An app drawable as a rail icon. */
internal fun drawableIcon(@DrawableRes id: Int): @Composable (Color) -> Unit = { Icon(painterResource(id), null, tint = it, modifier = Modifier.size(ICON)) }

/** A Material icon as a rail icon. */
internal fun vectorIcon(v: ImageVector): @Composable (Color) -> Unit = { Icon(v, null, tint = it, modifier = Modifier.size(ICON)) }

/**
 * Where a rail button sits: on the [end] rail (right or bottom, else left or top), in its
 * [bottom] group (the far end of the rail, else the near one), [index] buttons from that
 * group's outer end.
 */
internal data class RailSlot(val end: Boolean, val bottom: Boolean, val index: Int) {
    /** The button's centre (dp) along a rail [length] dp long. */
    fun centre(length: Float): Float {
        val step = (RAIL_BUTTON + RAIL_GAP).value
        val half = RAIL_BUTTON.value / 2
        return if (bottom) length - RAIL_PAD.value - index * step - half else RAIL_PAD.value + index * step + half
    }
}

/**
 * Whether [near] and [far] buttons fit at the two ends of a rail [length] dp long with the free
 * middle between them; if not (split screen, a small phone), the rail is one scrolling group.
 */
internal fun railFits(length: Float, near: Int, far: Int): Boolean {
    val n = near + far
    val groups = n * RAIL_BUTTON.value + (n - listOf(near, far).count { it > 0 }) * RAIL_GAP.value
    return 2 * RAIL_PAD.value + groups + RAIL_MIDDLE.value <= length
}

/** Where [flyout]'s button sits on a rail of [items], the first [split] in its near group. */
internal fun railSlot(items: List<RailItem>, split: Int, end: Boolean, flyout: Flyout): RailSlot? {
    val i = items.indexOfFirst { it.flyout == flyout }
    return when {
        i < 0 -> null
        i < split -> RailSlot(end, bottom = false, index = i)
        else -> RailSlot(end, bottom = true, index = items.size - 1 - i)
    }
}

/**
 * A rail, the [end] one (right or bottom) or the start one: the first [split] [items] at its near end, the rest at its far end, the middle free
 * (the camera hole sits in the middle of one long edge). [vertical]: a column, else a row.
 */
@Composable
internal fun CanvasRail(items: List<RailItem>, split: Int, end: Boolean, vertical: Boolean, open: Flyout?, onToggle: (Flyout) -> Unit, modifier: Modifier = Modifier) {
    val near = items.take(split)
    val far = items.drop(split)
    val buttons: @Composable (List<RailItem>) -> Unit = { list ->
        for (item in list) {
            RailButton(item, item.flyout != null && item.flyout == open, railTraversal(end, items.indexOf(item))) { item.flyout?.let(onToggle) ?: item.onClick() }
        }
    }
    if (far.isEmpty()) {
        // One group (a short rail, or few buttons): from the near end, scrolling when it does not fit.
        // A scroll is a TalkBack group of its own, which would hide the buttons' places among the rest.
        val scroller = modifier.semantics { isTraversalGroup = false }
        if (vertical) {
            Column(scroller.verticalScroll(rememberScrollState()).padding(vertical = RAIL_PAD), Arrangement.spacedBy(RAIL_GAP), Alignment.CenterHorizontally) { buttons(near) }
        } else {
            Row(scroller.horizontalScroll(rememberScrollState()).padding(horizontal = RAIL_PAD), Arrangement.spacedBy(RAIL_GAP), Alignment.CenterVertically) { buttons(near) }
        }
    } else if (vertical) {
        Column(modifier.padding(vertical = RAIL_PAD), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(verticalArrangement = Arrangement.spacedBy(RAIL_GAP)) { buttons(near) }
            Spacer(Modifier.weight(1f))
            Column(verticalArrangement = Arrangement.spacedBy(RAIL_GAP)) { buttons(far) }
        }
    } else {
        Row(modifier.padding(horizontal = RAIL_PAD), verticalAlignment = Alignment.CenterVertically) {
            Row(horizontalArrangement = Arrangement.spacedBy(RAIL_GAP)) { buttons(near) }
            Spacer(Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(RAIL_GAP)) { buttons(far) }
        }
    }
}

/** A 48 dp round icon button on a scrim; open (or [RailItem.filled]): the light fill. Long press: its name. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RailButton(item: RailItem, open: Boolean, traversal: Float, onClick: () -> Unit) {
    val lit = open || item.filled
    val fg = (if (lit) OnLight else SwTheme.colors.onScrim).let { if (item.enabled) it else it.copy(alpha = 0.4f) }
    val openWord = if (item.flyout == null) null else if (open) "Open" else "Closed"
    val state = listOfNotNull(item.state, openWord).joinToString(", ").ifEmpty { null }
    TooltipBox(TooltipDefaults.rememberPlainTooltipPositionProvider(), { PlainTooltip { Text(item.name) } }, rememberTooltipState()) {
        Box(
            Modifier.size(RAIL_BUTTON).clip(CircleShape).background(if (lit) SwTheme.colors.onScrim else SwTheme.colors.scrim)
                .clickable(enabled = item.enabled, onClickLabel = item.actionLabel, role = Role.Button, onClick = onClick)
                .semantics {
                    contentDescription = item.name
                    // Here, not on the TooltipBox: TalkBack ignores the index of a node it cannot focus.
                    traversalIndex = traversal
                    state?.let { stateDescription = it }
                },
            contentAlignment = Alignment.Center,
        ) { item.icon(fg) }
    }
}

/** TalkBack's place for the [i]th button of a rail: the start rail before the frame (0), the end rail after it; its flyout at +1. */
internal fun railTraversal(end: Boolean, i: Int): Float = (if (end) 100f else -100f) + 2 * i

/**
 * [open]'s flyout from its button on the start or end rail (each its items and split), if it has
 * a panel. [item]: the selected item's bounds (dp, this box's space) for a tool's panel, which
 * docks to a side of the frame ([panelKeep]); null: beside the button. [onClose]: its Close button.
 */
@Composable
internal fun OpenFlyout(open: Flyout, start: Pair<List<RailItem>, Int>, end: Pair<List<RailItem>, Int>, vertical: Boolean, gutter: Dp, item: Rect?, onClose: () -> Unit) {
    for ((rail, isEnd) in listOf(start to false, end to true)) {
        val (items, split) = rail
        val slot = railSlot(items, split, isEnd, open) ?: continue
        val i = items.indexOfFirst { it.flyout == open }
        val panel = items[i].panel ?: return
        RailFlyout(slot, vertical, gutter, items[i].name, railTraversal(isEnd, i) + 1, item, onClose, panel)
        return
    }
}

/**
 * The open flyout, a card over the frame between the rails (a [gutter] of black each side): a
 * tool's panel a full-height drawer [PANEL_WIDTH] wide at the side of the frame clear of the
 * selected [item], over it when there is no room ([panelDock]), docked again only when the item
 * comes onto it ([panelKeep]); with no item next to its button at [slot]. Scrolled when taller.
 * Taps inside stay inside: the canvas closes a flyout on a tap anywhere else, or its Close.
 * TalkBack reads it right after its button ([traversal]).
 */
@Composable
private fun RailFlyout(slot: RailSlot, vertical: Boolean, gutter: Dp, title: String, traversal: Float, item: Rect?, onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(Radius.xl)
    val placed = remember { PanelSpot() }
    Layout(
        content = {
            Column(
                Modifier.background(SwTheme.colors.scrim.copy(alpha = PANEL_ALPHA), shape)
                    .pointerInput(Unit) { detectTapGestures { } }
                    .semantics {
                        paneTitle = title
                        isTraversalGroup = true
                        traversalIndex = traversal
                    }
                    // Above the keyboard (the hex field, SWIRL-515): the focused field scrolls into view.
                    .imePadding()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 12.dp, end = 4.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // The header: its name and a Close, so TalkBack (no outside tap) can close it. A tool's
                // panel has a set width, Close at its end; the others are as wide as their content.
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(title, color = SwTheme.colors.onScrim, style = liveText(14, 700), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = item != null).padding(end = 8.dp).semantics { heading() })
                    IconButton(onClick = onClose, modifier = Modifier.size(48.dp)) { Icon(Icons.Filled.Close, "Close", tint = SwTheme.colors.onScrim) }
                }
                Column(Modifier.padding(end = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) { content() }
            }
        },
        modifier = Modifier.fillMaxSize(),
    ) { measurables, c ->
        val m = measurables.single()
        val w = c.maxWidth.toDp().value
        val h = c.maxHeight.toDp().value
        val area = railRoom(w, h, gutter.value, vertical)
        val (rect, p) = if (item == null) {
            val inner = area.deflate(PANEL_MARGIN)
            val p = m.measure(Constraints(maxWidth = inner.width.dp.roundToPx().coerceAtLeast(0), maxHeight = inner.height.dp.roundToPx().coerceAtLeast(0)))
            panelBeside(area, Size(p.width.toDp().value, p.height.toDp().value), railButton(slot, w, h, gutter.value, vertical)) to p
        } else {
            // A side drawer: the place kept while the item stays clear, the card its full height.
            val r = panelKeep(placed.rect, area, item, PANEL_WIDTH.value)
            placed.rect = r
            val pw = r.width.dp.roundToPx().coerceAtLeast(0)
            val ph = r.height.dp.roundToPx().coerceAtLeast(0)
            r to m.measure(Constraints(minWidth = pw, maxWidth = pw, minHeight = ph, maxHeight = ph))
        }
        layout(c.maxWidth, c.maxHeight) { p.place(rect.left.dp.roundToPx(), rect.top.dp.roundToPx()) }
    }
}

/** Where the open panel was placed last; layout only, no recomposition. */
private class PanelSpot(var rect: Rect? = null)

/** A tool panel's width; it never shrinks (content scrolls). */
internal val PANEL_WIDTH = 240.dp

/** The panel card: dark, the picture faintly through it. */
private const val PANEL_ALPHA = 0.88f

/** The least black beside the frame for a rail: a 48 dp button with 8 dp each side. */
internal val RAIL_ROOM = 64.dp
internal val RAIL_BUTTON = 48.dp

/** Between buttons, and the ≥8 dp between touch targets. */
internal val RAIL_GAP = 8.dp

/** From each end of a rail to its first button. */
internal val RAIL_PAD = 8.dp

/** The free middle between a rail's two groups: room for the camera hole (26 dp on the S24). */
internal val RAIL_MIDDLE = 48.dp
private val ICON = 24.dp
