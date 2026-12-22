package com.streamwizard.irl.ui.screens.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.diagnostics.DiagnosticsBundleBuilder
import com.streamwizard.irl.diagnostics.DiagnosticsOutcome
import com.streamwizard.irl.diagnostics.DiagnosticsPart
import com.streamwizard.irl.diagnostics.DiagnosticsRow
import com.streamwizard.irl.diagnostics.DiagnosticsSendState
import com.streamwizard.irl.ui.theme.BackTopBar
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * "Send diagnostics to StreamWizard" (SWIRL-497): one row per part with a switch, what is inside,
 * its size and time range, and Show (the exact redacted text that is sent). Nothing is sent until
 * the user taps Send; a failure waits for "Try again".
 */
@Composable
fun DiagnosticsSendScreen(
    state: DiagnosticsSendState,
    onToggle: (String, Boolean) -> Unit,
    onNote: (String) -> Unit,
    onSend: () -> Unit,
    onPreview: suspend (DiagnosticsPart) -> String,
    onBack: () -> Unit,
) {
    var showing by remember { mutableStateOf<DiagnosticsPart?>(null) }
    showing?.let { part ->
        PartPreview(part, onPreview) { showing = null }
        return
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(horizontal = Spacing.space2)) {
        BackTopBar("Send diagnostics", onBack)
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.space6), modifier = Modifier.padding(bottom = Spacing.space6)) {
            Text(
                "Only what you switch on below is sent to StreamWizard. Tap Show to see exactly what is sent. Keys, tokens and addresses are taken out first.",
                style = MaterialTheme.typography.bodyMedium,
                color = SwTheme.colors.mutedForeground,
                modifier = Modifier.padding(horizontal = Spacing.space2),
            )
            SettingsGroup("What to send", footer = state.loadError ?: if (state.loading) "Reading what can be sent..." else null) {
                state.rows.forEachIndexed { i, row ->
                    if (i > 0) SettingsDivider()
                    PartRow(row, enabled = !state.sending, onToggle = { onToggle(row.part.name, it) }, onShow = { showing = row.part })
                }
            }
            SettingsGroup("Note") {
                SettingsBox {
                    OutlinedTextField(
                        value = state.note,
                        onValueChange = onNote,
                        label = { Text("What went wrong? (optional)") },
                        supportingText = { Text("${state.note.length}/${DiagnosticsBundleBuilder.NOTE_MAX}") },
                        enabled = !state.sending,
                        minLines = 2,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            Outcome(state, onSend)
            if (state.outcome == null) {
                Button(onClick = onSend, enabled = state.canSend, modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space12)) {
                    Text(if (state.sending) "Sending..." else "Send to StreamWizard")
                }
            }
        }
    }
}

@Composable
private fun Outcome(state: DiagnosticsSendState, onSend: () -> Unit) {
    when (val o = state.outcome) {
        is DiagnosticsOutcome.Sent -> {
            val clipboard = LocalClipboardManager.current
            Column(Modifier.padding(horizontal = Spacing.space2)) {
                Text("Sent. Reference", style = MaterialTheme.typography.bodyLarge)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(o.ref, style = SwTheme.type.code, modifier = Modifier.weight(1f))
                    TextButton(onClick = { clipboard.setText(AnnotatedString(o.ref)) }) { Text("Copy") }
                }
                Text("Give this reference to support.", style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground)
            }
        }
        is DiagnosticsOutcome.Failed -> Column(Modifier.padding(horizontal = Spacing.space2), verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
            Text(o.message, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = onSend, enabled = state.canSend, modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space12)) { Text("Try again") }
        }
        null -> Unit
    }
}

@Composable
private fun PartRow(row: DiagnosticsRow, enabled: Boolean, onToggle: (Boolean) -> Unit, onShow: () -> Unit) {
    val p = row.part
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .toggleable(value = row.on, enabled = enabled, role = Role.Switch, onValueChange = onToggle)
            .then(RowPadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            RowText(p.title, p.summary, tag = null)
            Text(partFacts(p), style = MaterialTheme.typography.bodySmall, color = SwTheme.colors.mutedForeground)
        }
        TextButton(onClick = onShow) { Text("Show") }
        Spacer(Modifier.width(Spacing.space1))
        Switch(checked = row.on, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
private fun PartPreview(part: DiagnosticsPart, load: suspend (DiagnosticsPart) -> String, onClose: () -> Unit) {
    BackHandler(onBack = onClose)
    var text by remember(part) { mutableStateOf<String?>(null) }
    LaunchedEffect(part) { text = load(part) }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Spacing.space2)) {
        BackTopBar(part.title, onClose)
        Text(
            "This is the text that is sent. Long files show the first and last ${DiagnosticsBundleBuilder.PREVIEW_LINES} lines here.",
            style = MaterialTheme.typography.bodySmall,
            color = SwTheme.colors.mutedForeground,
            modifier = Modifier.padding(horizontal = Spacing.space2),
        )
        SelectionContainer(Modifier.weight(1f).verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(Spacing.space2)) {
            Text(text ?: "Loading...", style = SwTheme.type.code)
        }
    }
}

/** "1.2 MB, 18 Dec 14:05 to 16:20" from the part's size and time range. */
internal fun partFacts(p: DiagnosticsPart): String {
    val range = when {
        p.fromMs != null && p.toMs != null && p.fromMs == p.toMs -> "read now"
        p.fromMs != null && p.toMs != null -> "${dayTime(p.fromMs)} to ${if (sameDay(p.fromMs, p.toMs)) time(p.toMs) else dayTime(p.toMs)}"
        p.toMs != null -> "until ${dayTime(p.toMs)}"
        else -> null
    }
    return listOfNotNull(sizeText(p.sizeBytes), range).joinToString(", ")
}

internal fun sizeText(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "${bytes / 1024} KB"
    else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
}

private fun dayTime(ms: Long) = SimpleDateFormat("d MMM HH:mm", Locale.US).format(Date(ms))
private fun time(ms: Long) = SimpleDateFormat("HH:mm", Locale.US).format(Date(ms))
private fun sameDay(a: Long, b: Long) = SimpleDateFormat("yyyyMMdd", Locale.US).let { it.format(Date(a)) == it.format(Date(b)) }
