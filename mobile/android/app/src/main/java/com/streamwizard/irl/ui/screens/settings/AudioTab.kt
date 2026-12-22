package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.parseMicDelayMs
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.ui.screens.MicChoicePicker
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

@Composable
internal fun AudioTab(
    state: SettingsState,
    onMicChoice: (MicChoice) -> Unit,
    onMicDelayText: (String) -> Unit,
    onSaveMicDelay: () -> Unit,
    onAudioBitrate: (Int) -> Unit,
    onNoiseReduction: (Boolean) -> Unit,
) {
    SettingsGroup("Microphone") {
        SettingsBox {
            RowText("Mic choice", if (state.streamRunning) "Used after you stop the stream." else null, null)
            MicChoicePicker(state.micChoice, state.micOptions, enabled = !state.streamRunning, onSelect = onMicChoice)
        }
    }
    SettingsGroup("Sound") {
        SettingsChoiceRow(
            "Audio bitrate",
            AudioBitrate.STEPS_KBPS,
            state.audioBitrateKbps,
            AudioBitrate::label,
            onAudioBitrate,
        )
        SettingsDivider()
        SettingsSwitchRow(
            "Noise reduction",
            state.noiseReduction,
            onNoiseReduction,
            supporting = "Filters steady background noise like traffic. Not a wind filter.",
        )
    }
    SettingsAdvanced("Mic delay, to line the sound up with the picture.") {
        SettingsGroup("Mic delay") { MicDelayBox(state, onMicDelayText, onSaveMicDelay) }
    }
}

/** The delay for the mic in use (SWIRL-197): only an external mic has one; a running stream applies it within a second. */
@Composable
private fun MicDelayBox(state: SettingsState, onText: (String) -> Unit, onSave: () -> Unit) {
    val mic = state.mic
    val label = mic?.label ?: "unknown"
    val muted = SwTheme.colors.mutedForeground
    SettingsBox {
        RowText("Mic delay", null, null)
        if (mic?.external != true) {
            Text("Mic in use: $label. Only a USB, wired or Bluetooth mic has a delay setting.", style = MaterialTheme.typography.bodyMedium, color = muted)
            return@SettingsBox
        }
        Text("For: $label", style = MaterialTheme.typography.bodyMedium, color = muted)
        val parsed = parseMicDelayMs(state.micDelayText)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.space2)) {
            OutlinedTextField(
                value = state.micDelayText,
                onValueChange = onText,
                label = { Text("Delay (ms)") },
                singleLine = true,
                isError = parsed == null,
                supportingText = { Text(if (parsed == null) "0 to 500" else "saved: ${state.micDelaySavedMs} ms") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (parsed != null) onSave() }),
                modifier = Modifier.weight(1f),
            )
            val notSaveable = when (parsed) {
                null -> "Type a delay from 0 to 500 ms"
                state.micDelaySavedMs -> "Already saved"
                else -> null
            }
            SayWhyBox(notSaveable, "Save mic delay") {
                OutlinedButton(
                    enabled = notSaveable == null,
                    onClick = onSave,
                    modifier = Modifier.heightIn(min = Spacing.space12),
                ) { Text("Save") }
            }
        }
    }
}
