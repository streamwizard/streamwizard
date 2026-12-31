package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.switcher.SwitcherEditor
import com.streamwizard.irl.switcher.SwitcherReach
import com.streamwizard.irl.switcher.SwitcherSettings
import com.streamwizard.irl.switcher.SwitcherSetup
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

/*
 * The Switcher tab (SWIRL-491): where you stream and how long a frozen picture may last, as on the
 * deck. The server works out the places and numbers; this draws them. Scenes and everything else
 * stay on the website.
 */

internal const val SWITCHER_ON_WEBSITE = "Turn on the auto switcher on the website to pick a place here."
internal const val SWITCHER_NOT_AVAILABLE = "The auto switcher settings are not available on this server yet."
internal const val SWITCHER_NO_CONNECTION = "No connection. Showing the last known values."
internal const val SWITCHER_CANT_LOAD = "Could not load the auto switcher. Check your connection."
internal const val FROZEN_LABEL = "Switch scene when the picture is frozen for"
private const val OWN_TITLE = "Your own values"
private const val OWN_BLURB = "Set by you on the website"

/** The sentence under the frozen time: what a short dip does, and when it is not the place's own number. */
internal fun frozenSentence(s: SwitcherSettings): String {
    val dip = if (s.frozenS < s.shortDipBelowS) "A short dip also switches your scene." else "A short dip stays on your picture."
    val place = s.placeCard
    val changed = if (place != null && s.placeFrozenS != null) " Changed by you. ${place.title} uses ${s.placeFrozenS} s." else ""
    return dip + changed
}

@Composable
internal fun SwitcherTab(switcher: AutoSwitcher, streamRunning: Boolean) {
    LaunchedEffect(switcher) { switcher.refresh() }
    val saved by switcher.settings.collectAsState()
    val reach by switcher.reach.collectAsState()
    val edit by switcher.editor.state.collectAsState()
    SwitcherTabContent(saved, reach, edit, streamRunning, switcher::refresh, switcher.editor::pickPlace, switcher.editor::step)
}

@Composable
internal fun SwitcherTabContent(
    saved: SwitcherSettings?,
    reach: SwitcherReach,
    edit: SwitcherEditor.State,
    streamRunning: Boolean,
    onRetry: () -> Unit,
    onPick: (String) -> Unit,
    onStep: (Int) -> Unit,
) {
    val s = edit.pending ?: saved
    val editable = s?.setup == SwitcherSetup.ON
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            SettingsTabColumn(streamRunning) { SwitcherControls(s, reach, onRetry, onPick, onStep) }
        }
        if (editable) SaveStatus(if (edit.saving) SwitcherEditor.SAVING else edit.message)
    }
}

/** What the last save did. Under the scrolling controls: held sideways, the end of those is off the screen. */
@Composable
private fun SaveStatus(text: String?) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    // Always there, also empty: a screen reader only reads out changes of a text it knows.
    Box(Modifier.fillMaxWidth().padding(horizontal = Spacing.space4, vertical = Spacing.space2), contentAlignment = Alignment.Center) {
        Text(
            text.orEmpty(),
            style = MaterialTheme.typography.bodyMedium,
            color = SwTheme.colors.mutedForeground,
            modifier = Modifier.widthIn(max = SettingsTabMaxWidth).fillMaxWidth().padding(start = Spacing.space1).semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

@Composable
private fun SwitcherControls(s: SwitcherSettings?, reach: SwitcherReach, onRetry: () -> Unit, onPick: (String) -> Unit, onStep: (Int) -> Unit) {
    when {
        s == null -> SwitcherNote(
            when (reach) {
                SwitcherReach.UNSUPPORTED -> SWITCHER_NOT_AVAILABLE
                SwitcherReach.OFFLINE -> SWITCHER_CANT_LOAD
                else -> "Loading…"
            },
            onRetry = onRetry.takeIf { reach == SwitcherReach.OFFLINE },
        )
        s.setup != SwitcherSetup.ON -> SwitcherNote(SWITCHER_ON_WEBSITE)
        else -> {
            val offline = reach == SwitcherReach.OFFLINE
            if (offline) SwitcherNote(SWITCHER_NO_CONNECTION, onRetry)
            PlaceGroup(s, enabled = !offline, onPick = onPick)
            FrozenGroup(s, enabled = !offline, onStep = onStep)
        }
    }
}

@Composable
private fun SwitcherNote(text: String, onRetry: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().padding(horizontal = Spacing.space1), verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
        Text(text, style = MaterialTheme.typography.bodyLarge, color = SwTheme.colors.mutedForeground)
        onRetry?.let { TextButton(onClick = it, modifier = Modifier.heightIn(min = 48.dp)) { Text("Try again") } }
    }
}

@Composable
private fun PlaceGroup(s: SwitcherSettings, enabled: Boolean, onPick: (String) -> Unit) {
    SettingsGroup("Where are you streaming?") {
        Column(Modifier.selectableGroup()) {
            s.places.forEachIndexed { i, p ->
                if (i > 0) SettingsDivider()
                PlaceRow(placeIcon(p.id), p.title, p.blurb, s.place == p.id, enabled) { onPick(p.id) }
            }
            if (s.ownValues) {
                SettingsDivider()
                PlaceRow(R.drawable.ic_switcher_own, OWN_TITLE, OWN_BLURB, s.place == SwitcherSettings.OWN_PLACE, enabled) { onPick(SwitcherSettings.OWN_PLACE) }
            }
        }
    }
}

private fun placeIcon(id: String): Int = when (id) {
    "fixed" -> R.drawable.ic_switcher_fixed
    "city" -> R.drawable.ic_switcher_city
    "move" -> R.drawable.ic_switcher_move
    "remote" -> R.drawable.ic_switcher_remote
    else -> R.drawable.ic_switcher
}

/** One place: icon, title, blurb, and a check mark when picked (not colour alone). */
@Composable
private fun PlaceRow(icon: Int, title: String, blurb: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val muted = SwTheme.colors.mutedForeground
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .background(if (selected) MaterialTheme.colorScheme.secondary else Color.Transparent)
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .then(RowPadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = if (enabled) MaterialTheme.colorScheme.onSurface else muted, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(Spacing.space3))
        RowText(title, blurb, tag = null, modifier = Modifier.weight(1f), titleColor = if (enabled) Color.Unspecified else muted)
        if (selected) {
            Spacer(Modifier.width(Spacing.space3))
            Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(22.dp))
        }
    }
}

@Composable
private fun FrozenGroup(s: SwitcherSettings, enabled: Boolean, onStep: (Int) -> Unit) {
    SettingsGroup("Frozen picture", footer = frozenSentence(s)) {
        Column(RowPadding.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Spacing.space3)) {
            Text(FROZEN_LABEL, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.space3)) {
                StepButton(R.drawable.ic_minus, "Fewer seconds", enabled && s.frozenS > s.frozenMinS) { onStep(-1) }
                Text(
                    "${s.frozenS} s",
                    style = MaterialTheme.typography.headlineSmall,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.widthIn(min = 64.dp)
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(Radius.md))
                        .padding(vertical = Spacing.space2)
                        .clearAndSetSemantics {
                            contentDescription = "$FROZEN_LABEL ${s.frozenS} seconds"
                            liveRegion = LiveRegionMode.Polite
                        },
                )
                StepButton(R.drawable.ic_plus, "More seconds", enabled && s.frozenS < s.frozenMaxS) { onStep(1) }
            }
        }
    }
}

@Composable
private fun StepButton(icon: Int, label: String, enabled: Boolean, onClick: () -> Unit) {
    FilledTonalIconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(48.dp)) {
        Icon(painterResource(icon), contentDescription = label)
    }
}
