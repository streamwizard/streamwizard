package com.streamwizard.irl.ui.screens.settings

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.streamwizard.irl.settings.StreamDelay
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.roundToInt

/** The presets row's note (SWIRL-374), plus the lock while live. */
internal fun streamDelayText(ms: Int, live: Boolean): String =
    StreamDelay.presetText(ms) + if (live) " Change after Stop." else ""

/** The Network tab's delay presets (SWIRL-374). Locked while live: the delay cannot change mid-stream. */
@Composable
internal fun StreamDelayGroup(state: SettingsState, onDelay: (Int) -> Unit) {
    val live = state.streamRunning
    SettingsGroup("Stream delay", footer = "How far behind live your viewers are. A longer delay rides out a weak signal.") {
        SettingsChoiceRow(
            "Stream delay",
            StreamDelay.Preset.entries,
            StreamDelay.preset(state.streamDelayMs),
            { it?.label ?: "Custom" },
            { it?.let { p -> onDelay(p.ms) } },
            supporting = streamDelayText(state.streamDelayMs, live),
            enabled = { !live },
            reason = { if (live) "Change after Stop" else null },
        )
    }
}

/** Auto-grow's supporting text (SWIRL-392). */
internal val AUTO_GROW_TEXT = "On a signal drop the delay grows (up to ${StreamDelay.label(StreamDelay.AUTO_GROW_MAX_MS)}) so no video is lost. It never speeds up to catch up."

/**
 * Under Advanced on the Network tab: any delay from 0.8 to 10 s in 0.1 s steps, saved when the drag
 * ends, and the auto-grow switch (SWIRL-392, off by default). Both locked while live.
 */
@Composable
internal fun StreamDelayAdvanced(state: SettingsState, onDelay: (Int) -> Unit, onAutoGrow: (Boolean) -> Unit) {
    var drag by remember(state.streamDelayMs) { mutableIntStateOf(state.streamDelayMs) }
    SettingsGroup("Stream delay", footer = "Above ${StreamDelay.label(StreamDelay.RECOMMENDED_MAX_MS)} is allowed but not recommended: viewers and chat wait longer.") {
        SettingsSliderRow(
            title = "Custom delay",
            valueText = StreamDelay.label(drag),
            value = drag,
            min = StreamDelay.RANGE_MS.first,
            max = StreamDelay.RANGE_MS.last,
            onChange = { drag = StreamDelay.normalize(it.roundToInt()) },
            onDone = { onDelay(drag) },
            enabled = !state.streamRunning,
        )
        SettingsSwitchRow(
            "Auto-grow delay",
            state.autoGrow,
            onAutoGrow,
            supporting = AUTO_GROW_TEXT,
            enabled = !state.streamRunning,
            reason = "Change after Stop",
        )
        if (state.streamRunning) {
            Text("Change after Stop.", style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground, modifier = RowPadding)
        }
    }
}
