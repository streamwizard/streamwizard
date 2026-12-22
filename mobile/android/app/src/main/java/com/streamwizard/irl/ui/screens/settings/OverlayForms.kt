package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import com.streamwizard.irl.overlay.OverlayScene
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

// The "Add overlay" forms (SWIRL-62), shared by Settings > Overlays and the live view's layout canvas (SWIRL-65).

@Composable
internal fun SceneForm(scenes: ScenesState, isAdded: (OverlayScene) -> Boolean, onRetry: () -> Unit, onAdd: (OverlayScene) -> Unit) {
    when (scenes) {
        ScenesState.Loading -> Muted("Loading your overlays…")
        ScenesState.Failed -> Row(verticalAlignment = Alignment.CenterVertically) {
            Muted("Could not load your overlays.", Modifier.weight(1f))
            OutlinedButton(onClick = onRetry, modifier = Modifier.heightIn(min = Spacing.space12)) { Text("Retry") }
        }
        is ScenesState.Loaded -> if (scenes.scenes.isEmpty()) {
            Muted("No overlays in your StreamWizard account yet.")
        } else {
            ScenePicker(scenes.scenes, isAdded, onAdd)
        }
    }
}

@Composable
private fun ScenePicker(scenes: List<OverlayScene>, isAdded: (OverlayScene) -> Boolean, onAdd: (OverlayScene) -> Unit) {
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    var open by remember { mutableStateOf(false) }
    // Not chosen yet: the first scene not in the list.
    val selected = scenes.firstOrNull { it.id == selectedId } ?: scenes.firstOrNull { !isAdded(it) } ?: scenes.first()
    val label = { s: OverlayScene -> "${s.name} (${s.width}×${s.height})" + if (isAdded(s)) " (added)" else "" }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.space2)) {
        Box(Modifier.weight(1f)) {
            OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space12)) {
                Text(label(selected), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(Icons.Filled.ArrowDropDown, contentDescription = null)
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                for (scene in scenes) {
                    DropdownMenuItem(
                        text = { Text(label(scene)) },
                        onClick = {
                            selectedId = scene.id
                            open = false
                        },
                    )
                }
            }
        }
        SayWhyBox(if (isAdded(selected)) "Already in the list" else null, "Add") {
            OutlinedButton(onClick = { onAdd(selected) }, enabled = !isAdded(selected), modifier = Modifier.heightIn(min = Spacing.space12)) { Text("Add") }
        }
    }
}

/** Like an OBS browser source: name, URL and the page size. Not saveable state: the URL may hold a token. */
@Composable
internal fun CustomForm(onAdd: (String, String, Int?, Int?) -> String?) {
    var name by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var width by remember { mutableStateOf(OverlayEditor.DEFAULT_WIDTH.toString()) }
    var height by remember { mutableStateOf(OverlayEditor.DEFAULT_HEIGHT.toString()) }
    var problem by remember { mutableStateOf<String?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(
            url,
            {
                url = it
                problem = null
            },
            label = { Text("URL") },
            singleLine = true,
            isError = problem != null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.space2)) {
            val number = KeyboardOptions(keyboardType = KeyboardType.Number)
            OutlinedTextField(width, { width = it }, label = { Text("Width") }, singleLine = true, keyboardOptions = number, modifier = Modifier.weight(1f))
            OutlinedTextField(height, { height = it }, label = { Text("Height") }, singleLine = true, keyboardOptions = number, modifier = Modifier.weight(1f))
        }
        problem?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
        SayWhyBox(if (url.isBlank()) "Type the overlay's URL first" else null, "Add") {
            OutlinedButton(
                enabled = url.isNotBlank(),
                onClick = {
                    problem = onAdd(name, url, width.trim().toIntOrNull(), height.trim().toIntOrNull())
                    if (problem == null) {
                        name = ""
                        url = ""
                    }
                },
                modifier = Modifier.heightIn(min = Spacing.space12),
            ) { Text("Add") }
        }
    }
}

@Composable
internal fun Muted(text: String, modifier: Modifier = Modifier) = Text(text, style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground, modifier = modifier)
