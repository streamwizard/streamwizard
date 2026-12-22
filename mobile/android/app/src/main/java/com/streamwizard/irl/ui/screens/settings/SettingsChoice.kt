package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

/** How a choice is shown (SWIRL-368): the one rule for every choice row in the settings. */
internal enum class ChoiceStyle { TEXT, CHIPS, DROPDOWN }

/** Longest label that still fits a chip three to a row on a 360 dp phone. */
internal const val SHORT_LABEL = 12

/** One option: plain text, nothing to tap. 2–3 short labels: chips. More, or a long label: a dropdown. */
internal fun choiceStyle(labels: List<String>): ChoiceStyle = when {
    labels.size <= 1 -> ChoiceStyle.TEXT
    labels.size <= 3 && labels.all { it.length <= SHORT_LABEL } -> ChoiceStyle.CHIPS
    else -> ChoiceStyle.DROPDOWN
}

/**
 * One choice out of a few, shown by [choiceStyle]. [selected] may be none of [options] (no chip
 * selected). [enabled] greys an option out; [reason] says why (in the dropdown, on a chip's tap).
 */
@Composable
internal fun <T> SettingsChoiceRow(
    title: String,
    options: List<T>,
    selected: T,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    supporting: String? = null,
    preview: Boolean = false,
    enabled: (T) -> Boolean = { true },
    reason: (T) -> String? = { null },
) {
    val tag = if (preview) "Preview" else null
    when (choiceStyle(options.map(label))) {
        ChoiceStyle.TEXT -> Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).then(RowPadding), verticalAlignment = Alignment.CenterVertically) {
            RowText(title, supporting, tag, Modifier.weight(1f))
            Spacer(Modifier.width(Spacing.space3))
            Text(label(selected), style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground)
        }
        ChoiceStyle.CHIPS -> Column(RowPadding) {
            RowText(title, supporting, tag)
            ChoiceChips(title, options, selected, label, onSelect, enabled, reason)
        }
        ChoiceStyle.DROPDOWN -> Column(RowPadding, verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
            RowText(title, supporting, tag)
            ChoiceDropdown(title, options, selected, label, onSelect, enabled, reason)
        }
    }
}

/**
 * Selected: filled with a check; disabled: a dimmed outline. Distinct in dark and light (the defaults were both faint grey).
 * A tap on a disabled chip says its [reason] (SWIRL-378).
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
private fun <T> ChoiceChips(
    title: String,
    options: List<T>,
    selected: T,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    enabled: (T) -> Boolean,
    reason: (T) -> String?,
) {
    val scheme = MaterialTheme.colorScheme
    val colors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = scheme.primary,
        selectedLabelColor = scheme.onPrimary,
        selectedLeadingIconColor = scheme.onPrimary,
    )
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(Spacing.space2)) {
        for (option in options) {
            val isSelected = option == selected
            val on = enabled(option)
            SayWhyBox(if (on) null else reason(option), "$title: ${label(option)}") {
                FilterChip(
                    selected = isSelected,
                    onClick = { onSelect(option) },
                    label = { Text(label(option)) },
                    enabled = on,
                    leadingIcon = if (isSelected) {
                        { Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(FilterChipDefaults.IconSize)) }
                    } else {
                        null
                    },
                    colors = colors,
                    border = FilterChipDefaults.filterChipBorder(
                        enabled = on,
                        selected = isSelected,
                        borderColor = scheme.outline,
                        disabledBorderColor = scheme.outline.copy(alpha = 0.3f),
                    ),
                    // TalkBack reads "White balance: Auto, selected", not a bare "Auto".
                    modifier = Modifier.semantics { contentDescription = "$title: ${label(option)}" },
                )
            }
        }
    }
}

/** A read-only field that opens the options, like the mic picker. */
@OptIn(ExperimentalMaterial3Api::class) // ExposedDropdownMenuBox
@Composable
private fun <T> ChoiceDropdown(
    title: String,
    options: List<T>,
    selected: T,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    enabled: (T) -> Boolean,
    reason: (T) -> String?,
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { expanded = it }) {
        OutlinedTextField(
            value = label(selected),
            onValueChange = {},
            readOnly = true,
            singleLine = true,
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable).fillMaxWidth().semantics { contentDescription = "$title, ${label(selected)}" },
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (option in options) {
                val on = enabled(option)
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(label(option))
                            if (!on) reason(option)?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        }
                    },
                    onClick = {
                        expanded = false
                        onSelect(option)
                    },
                    enabled = on,
                    trailingIcon = if (option == selected) {
                        { Icon(Icons.Filled.Check, contentDescription = "Selected") }
                    } else {
                        null
                    },
                    contentPadding = ExposedDropdownMenuDefaults.ItemContentPadding,
                )
            }
        }
    }
}
