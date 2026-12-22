package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.SharedPreferencesMicChoiceSettings
import com.streamwizard.irl.media.audio.availableMicChoices

/**
 * The mic choice (SWIRL-115, `MicChoice`) as a dropdown: the choices this phone offers, saved at
 * once and used from the next start of the microphone (so not while live: [enabled] false then,
 * the current choice still shows). The notice while the chosen mic is not the route is in the
 * status line (StreamStatusLine). [textColor] for the field and caption on a dark plate (live view).
 * A tap on the greyed field says [MIC_AFTER_STOP] (SWIRL-378) through [rememberSayWhy].
 */
@Composable
fun MicChoicePicker(enabled: Boolean, modifier: Modifier = Modifier, textColor: Color = Color.Unspecified, onChoice: () -> Unit = {}) {
    val context = LocalContext.current.applicationContext
    val settings = remember { SharedPreferencesMicChoiceSettings(context) }
    val options = remember { availableMicChoices(context) }
    var choice by remember { mutableStateOf(settings.choice) }
    MicChoicePicker(choice, options, enabled, { option ->
        settings.choice = option
        choice = option
        onChoice()
    }, modifier, textColor)
}

/** Said on a tap on the greyed picker (SWIRL-378). */
const val MIC_AFTER_STOP = "Change the mic after Stop"

/** The same dropdown over state the caller holds (the settings screen, SWIRL-368): [onSelect] saves. */
@OptIn(ExperimentalMaterial3Api::class) // ExposedDropdownMenuBox
@Composable
fun MicChoicePicker(
    choice: MicChoice,
    options: List<MicChoice>,
    enabled: Boolean,
    onSelect: (MicChoice) -> Unit,
    modifier: Modifier = Modifier,
    textColor: Color = Color.Unspecified,
) {
    var expanded by remember { mutableStateOf(false) }
    if (!enabled) expanded = false // else the menu pops open again after Stop
    val fieldColor = textColor.takeOrElse { MaterialTheme.colorScheme.onSurface }
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SayWhyBox(if (enabled) null else MIC_AFTER_STOP, "Microphone: ${choice.label}") {
            ExposedDropdownMenuBox(expanded = expanded && enabled, onExpandedChange = { expanded = it && enabled }) {
                OutlinedTextField(
                    value = choice.label,
                    onValueChange = {},
                    readOnly = true,
                    enabled = enabled,
                    singleLine = true,
                    label = { Text("Microphone${if (enabled) "" else " (change after Stop)"}") },
                    trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded && enabled) },
                    // While live the current choice must stay readable (the default disabled text is 38 %).
                    colors = OutlinedTextFieldDefaults.colors(
                        disabledTextColor = fieldColor,
                        disabledLabelColor = fieldColor.copy(alpha = 0.85f),
                        disabledBorderColor = fieldColor.copy(alpha = 0.4f),
                        disabledTrailingIconColor = fieldColor.copy(alpha = 0.4f),
                    ),
                    modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable, enabled).fillMaxWidth(),
                )
                ExposedDropdownMenu(expanded = expanded && enabled, onDismissRequest = { expanded = false }) {
                    for (option in options) {
                        DropdownMenuItem(
                            text = { Text(option.label) },
                            onClick = {
                                expanded = false
                                onSelect(option)
                            },
                            contentPadding = ExposedDropdownMenuDefaults.ItemContentPadding,
                        )
                    }
                }
            }
        }
        if (choice !in options) Text("${choice.label} is not available on this phone: phone mic", color = textColor, style = MaterialTheme.typography.bodySmall)
    }
}
