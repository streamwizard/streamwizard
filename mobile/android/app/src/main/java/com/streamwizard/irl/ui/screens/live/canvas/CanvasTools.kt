package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/*
 * The pieces inside the canvas's panels (SWIRL-515): compact controls that fit a panel's width
 * (no sideways scroll). A picked choice is a light fill with dark content and a check (a shape
 * and a contrast change, never a colour alone), and says so to TalkBack.
 */

/** A small, quiet section name above a panel's controls. */
@Composable
internal fun PanelLabel(text: String) {
    Text(text, color = SwTheme.colors.onScrim.copy(alpha = 0.72f), style = liveText(12, 700), maxLines = 1, modifier = Modifier.padding(top = 4.dp).semantics { heading() })
}

/**
 * A slider the panel's width with its value in words at the end ([valueText]). Previews through
 * [onChange], saves at [onEnd]: at the end of a drag, or when it leaves mid-drag (Back, another
 * selection, its flyout closed).
 */
@Composable
internal fun PanelSlider(name: String, value: Float, range: ClosedFloatingPointRange<Float>, valueText: String, onChange: (Float) -> Unit, onEnd: () -> Unit) {
    val latestEnd by rememberUpdatedState(onEnd)
    DisposableEffect(Unit) { onDispose { latestEnd() } }
    val c = SwTheme.colors.onScrim
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Slider(
            value = value,
            onValueChange = onChange,
            onValueChangeFinished = onEnd,
            valueRange = range,
            colors = SliderDefaults.colors(thumbColor = c, activeTrackColor = c, inactiveTrackColor = c.copy(alpha = 0.25f)),
            modifier = Modifier.weight(1f).semantics { contentDescription = name },
        )
        Text(valueText, color = c, style = liveText(14, 700), maxLines = 1, textAlign = TextAlign.End, modifier = Modifier.widthIn(min = 48.dp))
    }
}

/**
 * A choice as a tile, at least 64 x 48 dp: [icon] (if any) over [label]. Picked: a light fill and a check
 * in its corner; else an outline.
 */
@Composable
internal fun IconTile(label: String, picked: Boolean, onClick: () -> Unit, icon: (@Composable (Color) -> Unit)? = null) {
    val fg = if (picked) OnLight else SwTheme.colors.onScrim
    val shape = RoundedCornerShape(Radius.lg)
    Box(
        Modifier.widthIn(min = 64.dp).heightIn(min = 48.dp).clip(shape)
            .background(if (picked) SwTheme.colors.onScrim else Color.Transparent)
            .border(1.dp, SwTheme.colors.onScrim.copy(alpha = if (picked) 1f else 0.4f), shape)
            .selectable(picked, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            icon?.let { Box(Modifier.size(28.dp, 20.dp), contentAlignment = Alignment.Center) { it(fg) } }
            Text(label, color = fg, style = liveText(12, 600), maxLines = 1)
        }
        if (picked) Icon(Icons.Filled.Check, null, tint = fg, modifier = Modifier.align(Alignment.TopEnd).size(12.dp))
    }
}

/** An action as a list row ("Turn 90°"), 48 dp high: an icon and its name; greyed and no tap when not [enabled]. */
@Composable
internal fun PanelButton(label: String, painter: Painter, enabled: Boolean, onClick: () -> Unit) {
    val fg = SwTheme.colors.onScrim.copy(alpha = if (enabled) 1f else 0.4f)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(Radius.lg))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(painter, null, tint = fg, modifier = Modifier.size(24.dp))
        Text(label, color = fg, style = liveText(15, 600), maxLines = 1)
    }
}
