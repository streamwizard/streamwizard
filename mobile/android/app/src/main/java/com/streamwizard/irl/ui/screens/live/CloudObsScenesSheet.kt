package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import com.streamwizard.irl.obs.ObsSceneItem
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.flow.merge

/**
 * The scene switcher (SWIRL-419, glove-friendly in SWIRL-50): open from the Cloud OBS chip while
 * OBS runs, with the program scene's sources below it. Loads when it opens and when OBS comes up
 * while open; closes when OBS stops. A failed command and a switch made elsewhere go to [onError]
 * (the rail hint), also while the sheet is closed.
 */
@Composable
internal fun BoxScope.CloudObsScenesSheet(open: Boolean, running: Boolean, scenes: CloudObsScenes, onClose: () -> Unit, onError: (String) -> Unit) {
    val view by scenes.view.collectAsState()
    val error by rememberUpdatedState(onError)
    LaunchedEffect(scenes) { merge(scenes.errors, scenes.notices).collect { error(it) } }
    LaunchedEffect(open, running) { if (open && running) scenes.load() }
    val close by rememberUpdatedState(onClose)
    LaunchedEffect(running) { if (!running) close() }
    LiveSheet(view.takeIf { open && running }, "Scenes", onClose, SheetAnchor.TopEnd) { v ->
        // The sheet covers the rail hint, so a refused tap's notice would not show: say it here (SWIRL-51).
        if (v.privacy.holds) Text(PRIVACY_HOLDS_SCENE, color = SwTheme.colors.mutedForeground, style = liveText(15, 500), modifier = Modifier.padding(bottom = 8.dp))
        SceneList(v, onSwitch = { scenes.switch(it) })
        v.sources?.let { SourceList(it, v.toggling, onToggle = { id, on -> scenes.toggle(id, on) }) }
    }
    // A failed switch or hold (SWIRL-516), beside the sheet so no tile moves under a finger. No live region: the rail hint is one.
    view.switchError?.takeIf { open && running && it != PRIVACY_HOLDS_SCENE }?.let { ScenesFailure(it, Modifier.align(Alignment.BottomStart)) }
}

@Composable
private fun ScenesFailure(text: String, modifier: Modifier) {
    val shape = RoundedCornerShape(Radius.lg)
    Text(
        text,
        color = SwTheme.colors.onScrim,
        style = liveText(15, 600),
        modifier = modifier.padding(LIVE_EDGE).padding(end = SHEET_WIDTH + 8.dp).widthIn(max = SHEET_WIDTH)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh, shape)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .padding(horizontal = 16.dp, vertical = 12.dp),
    )
}

@Composable
private fun SceneList(v: ScenesView, onSwitch: (String) -> Unit) {
    if (v.scenes.isEmpty()) {
        Text(if (v.loading) "Loading…" else "No scenes", color = SwTheme.colors.mutedForeground, style = liveText(15, 500), modifier = Modifier.padding(vertical = 12.dp))
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        v.scenes.forEach { s ->
            val current = s.uuid == v.currentUuid
            // Gloves: the whole tile is the target. On air is a tinted tile and a label, never colour alone.
            Row(
                Modifier.fillMaxWidth().heightIn(min = 72.dp)
                    .background(if (current) SwTheme.colors.statusGood.copy(alpha = 0.22f) else SwTheme.colors.onScrim.copy(alpha = 0.06f), TILE_SHAPE)
                    .selectable(selected = current, enabled = v.switching == null, role = Role.RadioButton) { onSwitch(s.uuid) }
                    .padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(s.name, color = SwTheme.colors.onScrim, style = liveText(20, if (current) 700 else 500), modifier = Modifier.weight(1f))
                when {
                    v.switching == s.uuid -> Text("…", color = SwTheme.colors.mutedForeground, style = liveText(20, 700))
                    current -> Text("ON AIR", color = SwTheme.colors.statusGood, style = liveText(14, 800))
                }
            }
        }
    }
}

/** The program scene's top-level sources, top first; each row toggles as a whole (gloves, TalkBack). */
@Composable
private fun SourceList(items: List<ObsSceneItem>, toggling: Set<Int>, onToggle: (Int, Boolean) -> Unit) {
    Text("Sources", color = SwTheme.colors.onScrim, style = liveText(17, 700), modifier = Modifier.padding(top = 16.dp, bottom = 4.dp).semantics { heading() })
    if (items.isEmpty()) {
        Text("No sources", color = SwTheme.colors.mutedForeground, style = liveText(15, 500), modifier = Modifier.padding(vertical = 12.dp))
        return
    }
    items.forEach { item ->
        Row(
            Modifier.fillMaxWidth().heightIn(min = 64.dp)
                .toggleable(value = item.enabled, enabled = item.id !in toggling, role = Role.Switch) { onToggle(item.id, it) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(item.name, color = SwTheme.colors.onScrim, style = liveText(18, 500), modifier = Modifier.weight(1f))
            Switch(checked = item.enabled, onCheckedChange = null, enabled = item.id !in toggling)
        }
    }
}

private val TILE_SHAPE = RoundedCornerShape(12.dp)

/** Tells [link] while the live view is started (SWIRL-50: the link owns the socket to Cloud OBS). */
@Composable
internal fun CloudObsSceneEvents(link: CloudObsLink?) {
    if (link != null) {
        LifecycleStartEffect(link) {
            link.liveViewStarted(true)
            onStopOrDispose { link.liveViewStarted(false) }
        }
    }
}
