package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.overlay.Layout
import com.streamwizard.irl.overlay.Layouts
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayLayouts
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/** A text button on a scrim plate, 48 dp high, an optional icon before and after; greyed text and no tap when not [enabled]. */
@Composable
internal fun PlateButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    trailing: ImageVector? = null,
    background: Color = SwTheme.colors.scrim,
    color: Color = SwTheme.colors.onScrim,
) {
    val tint = if (enabled) color else color.copy(alpha = 0.5f)
    Row(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(Radius.lg)).background(background)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        icon?.let { Icon(it, null, tint = tint, modifier = Modifier.size(20.dp)) }
        Text(text, color = tint, style = liveText(15, 600), maxLines = 1)
        trailing?.let { Icon(it, null, tint = tint, modifier = Modifier.size(20.dp)) }
    }
}

/**
 * The left rail (SWIRL-515): the whole layout. Layouts (switch, new, duplicate, rename, delete;
 * its name says which is in use), Add overlay and Refresh overlays (every page loads again) at
 * the near end; Layers and Settings (camera picture, snapping, PiP on or off) at the far end.
 * [onDialog]: a layout dialog to show.
 */
internal fun layoutRail(
    control: LayoutCanvasControl,
    layouts: Layouts,
    overlays: List<Overlay>,
    snap: Boolean,
    onSnap: (Boolean) -> Unit,
    pip: PipControl?,
    pipState: PipState,
    layers: @Composable ColumnScope.() -> Unit,
    onPicked: () -> Unit,
    onDialog: (LayoutDialog) -> Unit,
): List<RailItem> = listOf(
    RailItem("Layout: ${layouts.active.name}", drawableIcon(R.drawable.ic_live_layout), Flyout.LAYOUTS, panel = { LayoutMenu(layouts, control.layouts, onPicked, onDialog) }),
    RailItem("Add overlay", vectorIcon(Icons.Filled.Add), Flyout.ADD, panel = { Column(Modifier.width(ADD_WIDTH)) { AddOverlayContent(control, overlays) } }),
    RailItem("Refresh overlays", vectorIcon(Icons.Filled.Refresh), onClick = control::refresh),
    RailItem("Layers", drawableIcon(R.drawable.ic_layers), Flyout.LAYERS, panel = layers),
    RailItem("Settings", vectorIcon(Icons.Filled.Settings), Flyout.SETTINGS, panel = { CanvasSettings(control, snap, onSnap, pip, pipState) }),
)

/**
 * The canvas settings: the camera picture, snapping and (SWIRL-514, with a [pip])
 * picture-in-picture, each a row with its state in a word and a switch; PiP's note (why it cannot
 * go on) under its row.
 */
@Composable
private fun CanvasSettings(control: LayoutCanvasControl, snap: Boolean, onSnap: (Boolean) -> Unit, pip: PipControl?, pipState: PipState) {
    Column(Modifier.width(SIDE_PANEL_WIDTH)) {
        PanelLabel("Canvas")
        SettingRow("Camera picture", control.cameraOn) { control.cameraOn = it }
        SettingRow("Snapping", snap, onSnap)
        if (pip != null) {
            PanelLabel("Stream")
            SettingRow("Picture-in-picture", pipState.on && pipState.reason == null, pip::setEnabled)
            pipState.message?.let { Text(it, color = SwTheme.colors.onScrim.copy(alpha = 0.8f), style = liveText(13, 500), modifier = Modifier.padding(bottom = 8.dp)) }
        }
    }
}

/** A setting: its name, its state in a word ("On", "Off"), and a switch (a check or a cross on the knob); the whole row toggles. */
@Composable
private fun SettingRow(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
    val c = SwTheme.colors.onScrim
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(on, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(label, color = c, style = liveText(15, 600), maxLines = 1, modifier = Modifier.weight(1f))
        Text(if (on) "On" else "Off", color = c, style = liveText(14, 700))
        Switch(
            checked = on,
            onCheckedChange = null,
            thumbContent = { Icon(if (on) Icons.Filled.Check else Icons.Filled.Close, null, modifier = Modifier.size(SwitchDefaults.IconSize)) },
            colors = SwitchDefaults.colors(
                checkedThumbColor = OnLight, checkedTrackColor = c, checkedIconColor = c, checkedBorderColor = c,
                uncheckedThumbColor = c.copy(alpha = 0.8f), uncheckedTrackColor = Color.Transparent, uncheckedIconColor = OnLight, uncheckedBorderColor = c.copy(alpha = 0.6f),
            ),
        )
    }
}

private val SIDE_PANEL_WIDTH = 300.dp
private val ADD_WIDTH = 340.dp

internal enum class LayoutDialog { RENAME, DELETE }

/** The layouts (the one in use checked and said), then their actions; a pick closes the flyout ([onPicked]). */
@Composable
private fun LayoutMenu(layouts: Layouts, store: OverlayLayouts, onPicked: () -> Unit, onDialog: (LayoutDialog) -> Unit) {
    val active = layouts.active
    Column(Modifier.width(SIDE_PANEL_WIDTH)) {
        PanelLabel("Layouts")
        for (l in layouts.list) {
            val inUse = l.id == active.id
            MenuRow(l.name, if (inUse) vectorIcon(Icons.Filled.Check) else null, Modifier.semantics { if (inUse) stateDescription = "In use" }) {
                onPicked()
                store.switchTo(l.id)
            }
        }
        PanelLabel("Manage")
        MenuRow("New layout", vectorIcon(Icons.Filled.Add)) { onPicked(); store.create() }
        MenuRow("Duplicate layout", drawableIcon(R.drawable.ic_layers)) { onPicked(); store.duplicate() }
        MenuRow("Rename layout", vectorIcon(Icons.Filled.Edit)) { onPicked(); onDialog(LayoutDialog.RENAME) }
        MenuRow(if (layouts.list.size > 1) "Delete layout" else "Delete layout (keep at least one)", vectorIcon(Icons.Filled.Delete), enabled = layouts.list.size > 1) { onPicked(); onDialog(LayoutDialog.DELETE) }
    }
}

/** A menu line, 48 dp high: a [lead] icon (or its room, in the colour it is given) and [text]; greyed and no tap when not [enabled]. */
@Composable
private fun MenuRow(text: String, lead: (@Composable (Color) -> Unit)? = null, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val c = SwTheme.colors.onScrim.copy(alpha = if (enabled) 1f else 0.5f)
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(Radius.lg)).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(24.dp)) { lead?.invoke(c) }
        Text(text, color = c, style = liveText(15, 600), maxLines = 1)
    }
}

/** The rename or delete dialog of the layout in use, while [dialog] is set. */
@Composable
internal fun LayoutDialogs(dialog: LayoutDialog?, store: OverlayLayouts, onDismiss: () -> Unit) {
    val active = store.state.collectAsState().value.active
    when (dialog) {
        LayoutDialog.RENAME -> RenameDialog(active, onRename = { store.rename(active.id, it) }, onDismiss = onDismiss)
        LayoutDialog.DELETE -> AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("Delete ${active.name}?") },
            text = { Text("The overlays stay in your list; only this layout goes.") },
            confirmButton = { TextButton(onClick = { onDismiss(); store.delete(active.id) }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        )
        null -> Unit
    }
}

@Composable
private fun RenameDialog(layout: Layout, onRename: (String) -> Unit, onDismiss: () -> Unit) {
    var name by remember(layout.id) { mutableStateOf(layout.name) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Rename layout") },
        text = { OutlinedTextField(name, { name = it.take(OverlayLayouts.MAX_NAME) }, label = { Text("Name") }, singleLine = true) },
        confirmButton = {
            TextButton(onClick = { onRename(name); onDismiss() }, enabled = name.isNotBlank()) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
