package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.screens.settings.CustomForm
import com.streamwizard.irl.ui.screens.settings.SceneForm
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * The canvas's "Add overlay" sheet (SWIRL-65): overlays in the list but not in this layout come
 * back with one tap; a new StreamWizard scene or custom URL is added as in Settings > Overlays
 * (same forms and rules, [LayoutCanvasControl.editor]), switched on in this layout.
 */
@Composable
internal fun ColumnScope.AddOverlayContent(control: LayoutCanvasControl, overlays: List<Overlay>) {
    val editor = control.editor
    val scenes by editor.scenes.collectAsState()
    LaunchedEffect(editor) { editor.reloadScenes() }
    var kind by rememberSaveable { mutableStateOf(OverlayKind.STREAMWIZARD) }
    CompositionLocalProvider(LocalContentColor provides SwTheme.colors.onScrim) {
        val hidden = overlays.filter { !it.showOnPhone }
        if (hidden.isNotEmpty()) {
            PanelLabel("Not in this layout")
            for (o in hidden) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(o.name, style = liveText(15, 500), modifier = Modifier.weight(1f))
                    TextButton(onClick = { editor.setShown(o.id, true) }, modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Add ${o.name}" }) { Text("Add") }
                }
            }
        }
        PanelLabel("New overlay")
        Row(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (k in OverlayKind.entries) IconTile(if (k == OverlayKind.STREAMWIZARD) "StreamWizard" else "Custom URL", kind == k, { kind = k })
        }
        when (kind) {
            OverlayKind.STREAMWIZARD -> {
                val urls = overlays.mapTo(HashSet()) { it.url }
                SceneForm(scenes, { editor.sceneUrl(it) in urls }, editor::reloadScenes, editor::addScene)
            }
            OverlayKind.CUSTOM -> CustomForm(editor::addCustom)
        }
    }
}
