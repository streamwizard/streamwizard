package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.gl.PIP_ID
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.visibleRect
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * The items [id] can move just above (first) and just below (second) in [drawn] (bottom first):
 * its neighbours. The PiP stays at the bottom, as the stage draws it: it never moves, nothing
 * goes under it.
 */
internal fun layerNeighbours(drawn: List<Overlay>, id: String): Pair<String?, String?> {
    val i = drawn.indexOfFirst { it.id == id }
    if (id == PIP_ID || i < 0) return null to null
    return drawn.getOrNull(i + 1)?.id to drawn.getOrNull(i - 1)?.id?.takeIf { it != PIP_ID }
}

/**
 * [drawn] in the order its TalkBack nodes are placed: biggest first, at equal size the PiP last.
 * TalkBack drops a node that a later one covers, so a full-frame overlay goes under the small ones.
 */
internal fun talkBackOrder(drawn: List<Overlay>, aspect: Float): List<Overlay> =
    drawn.sortedWith(compareByDescending<Overlay> { visibleRect(it, aspect).run { (right - left) * (bottom - top) } }.thenBy { it.id == PIP_ID })

/** [id] taken out and put back just above (after, in this bottom-first list) or below [other]; unchanged when either is missing. */
internal fun List<Overlay>.movedNextTo(id: String, other: String, above: Boolean): List<Overlay> {
    val moving = firstOrNull { it.id == id } ?: return this
    val rest = filter { it.id != id }
    val at = rest.indexOfFirst { it.id == other }
    if (at < 0) return this
    return rest.toMutableList().apply { add(if (above) at + 1 else at, moving) }
}

/**
 * The Layers flyout (SWIRL-515): the layout's items top first. A tap selects one, also one
 * hidden under a full-frame overlay; the arrows move it one place up or down. Each row says
 * whether it goes with the stream (a stream mark or a phone).
 */
@Composable
internal fun LayersList(drawn: List<Overlay>, selectedId: String?, onSelect: (String) -> Unit, onMove: (id: String, other: String, above: Boolean) -> Unit) {
    Column(Modifier.width(LAYERS_WIDTH)) {
        for (o in drawn.asReversed()) {
            val (up, down) = layerNeighbours(drawn, o.id)
            LayerRow(o, o.id == selectedId, up, down, { onSelect(o.id) }, onMove)
        }
    }
}

@Composable
private fun LayerRow(o: Overlay, picked: Boolean, up: String?, down: String?, onSelect: () -> Unit, onMove: (String, String, Boolean) -> Unit) {
    val fg = if (picked) OnLight else SwTheme.colors.onScrim
    val pip = o.id == PIP_ID
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        // Picked: a light fill and a check, and TalkBack says "selected".
        Row(
            Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(Radius.lg))
                .background(if (picked) SwTheme.colors.onScrim else Color.Transparent)
                .selectable(picked, onClick = onSelect).padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.size(20.dp)) { if (picked) Icon(Icons.Filled.Check, null, tint = fg) }
            Text(o.name, color = fg, style = liveText(14, 600), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            val (icon, said) = when {
                pip -> R.drawable.ic_live_pip to "Picture-in-picture, always at the bottom"
                o.inStream -> R.drawable.ic_stat_streaming to "In stream"
                else -> R.drawable.ic_smartphone to "Phone only"
            }
            Icon(painterResource(icon), said, tint = fg, modifier = Modifier.size(20.dp))
        }
        if (!pip) {
            Arrow(Icons.Filled.KeyboardArrowUp, "Move ${o.name} up", up?.let { { onMove(o.id, it, true) } })
            Arrow(Icons.Filled.KeyboardArrowDown, "Move ${o.name} down", down?.let { { onMove(o.id, it, false) } })
        }
    }
}

/** An arrow button, 48 dp; greyed and no tap without [onClick] (already at that end). */
@Composable
private fun Arrow(icon: ImageVector, said: String, onClick: (() -> Unit)?) {
    val c = SwTheme.colors.onScrim
    IconButton(
        onClick = { onClick?.invoke() },
        enabled = onClick != null,
        colors = IconButtonDefaults.iconButtonColors(contentColor = c, disabledContentColor = c.copy(alpha = 0.3f)),
        modifier = Modifier.size(48.dp),
    ) { Icon(icon, said) }
}

private val LAYERS_WIDTH = 320.dp
