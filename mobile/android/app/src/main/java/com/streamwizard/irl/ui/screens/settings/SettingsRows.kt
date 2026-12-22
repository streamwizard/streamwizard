package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.rememberSayWhy
import com.streamwizard.irl.ui.screens.sayWhy
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

/** A titled card of rows (SWIRL-298): muted section header above, hairline border, rounded corners. */
@Composable
internal fun SettingsGroup(title: String, footer: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        Text(
            title.uppercase(),
            style = SwTheme.type.eyebrow,
            color = SwTheme.colors.mutedForeground,
            modifier = Modifier.padding(start = Spacing.space1, bottom = Spacing.space2),
        )
        SettingsCard(content)
        if (footer != null) {
            Text(
                footer,
                style = MaterialTheme.typography.bodyMedium,
                color = SwTheme.colors.mutedForeground,
                modifier = Modifier.padding(start = Spacing.space1, top = Spacing.space2),
            )
        }
    }
}

@Composable
private fun SettingsCard(content: @Composable ColumnScope.() -> Unit) = Surface(
    color = MaterialTheme.colorScheme.surfaceContainer,
    shape = RoundedCornerShape(Radius.lg),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    shadowElevation = SwTheme.colors.cardElevation,
    modifier = Modifier.fillMaxWidth(),
) { Column(content = content) }

/** Hairline between two rows of a [SettingsGroup]. */
@Composable
internal fun SettingsDivider() = HorizontalDivider(Modifier.padding(horizontal = Spacing.space4), color = MaterialTheme.colorScheme.outlineVariant)

/** Row title, an optional tag ("Preview") and muted supporting text. */
@Composable
internal fun RowText(title: String, supporting: String?, tag: String?, modifier: Modifier = Modifier, titleColor: Color = Color.Unspecified) {
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = titleColor,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (tag != null) {
                Spacer(Modifier.width(Spacing.space2))
                SettingsTag(tag)
            }
        }
        if (supporting != null) Text(supporting, style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground)
    }
}

@Composable
internal fun SettingsTag(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.SemiBold,
        color = SwTheme.colors.accentText,
        maxLines = 1,
        modifier = Modifier
            .background(SwTheme.colors.colorThree.copy(alpha = 0.15f), RoundedCornerShape(Radius.sm))
            .padding(horizontal = 6.dp, vertical = 1.dp),
    )
}

internal val RowPadding = Modifier.padding(horizontal = Spacing.space4, vertical = Spacing.space3)

/**
 * A switch row: the whole row toggles (one 48 dp+ target), label left, switch right. Greyed out,
 * a tap says why (SWIRL-378): [reason], else [supporting].
 */
@Composable
internal fun SettingsSwitchRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    supporting: String? = null,
    preview: Boolean = false,
    enabled: Boolean = true,
    reason: String? = supporting,
) {
    val say = rememberSayWhy()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .then(
                // TalkBack still hears On/Off next to "Not available".
                if (!enabled && reason != null) Modifier.sayWhy(reason, say).semantics { toggleableState = ToggleableState(checked) }
                else Modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onCheckedChange),
            )
            .then(RowPadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RowText(title, supporting, if (preview) "Preview" else null, Modifier.weight(1f))
        Spacer(Modifier.width(Spacing.space3))
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

/** A 0..max slider with its value on the right; [steps] stops between the ends; [onDone] when the drag ends. */
@Composable
internal fun SettingsSliderRow(
    title: String,
    valueText: String,
    value: Int,
    max: Int,
    onChange: (Float) -> Unit,
    onDone: () -> Unit,
    steps: Int = 0,
    min: Int = 0,
    enabled: Boolean = true,
) {
    Column(RowPadding) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            RowText(title, null, null, Modifier.weight(1f))
            Text(valueText, style = SwTheme.type.stat, color = SwTheme.colors.mutedForeground)
        }
        Slider(
            value = value.toFloat(),
            onValueChange = onChange,
            onValueChangeFinished = onDone,
            valueRange = min.toFloat()..max.toFloat(),
            steps = steps,
            enabled = enabled,
            // TalkBack: "Wi-Fi max share, Max 60%", not a bare percentage.
            modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space12).semantics {
                contentDescription = title
                stateDescription = valueText
            },
        )
    }
}

/**
 * A tappable row (opens something or runs an action): optional value on the right, then a chevron.
 * Greyed out, a tap says why (SWIRL-378): [reason], else [supporting].
 */
@Composable
internal fun SettingsActionRow(
    title: String,
    onClick: () -> Unit,
    supporting: String? = null,
    value: String? = null,
    enabled: Boolean = true,
    destructive: Boolean = false,
    chevron: Boolean = true,
    reason: String? = supporting,
) {
    val muted = SwTheme.colors.mutedForeground
    val say = rememberSayWhy()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .then(if (!enabled && reason != null) Modifier.sayWhy(reason, say) else Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick))
            .then(RowPadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val color = when {
            !enabled -> muted
            destructive -> MaterialTheme.colorScheme.error
            else -> Color.Unspecified
        }
        RowText(title, supporting, tag = null, modifier = Modifier.weight(1f), titleColor = color)
        if (value != null) {
            Spacer(Modifier.width(Spacing.space3))
            Text(value, style = MaterialTheme.typography.bodyMedium, color = muted)
        }
        if (chevron) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = muted, modifier = Modifier.size(20.dp))
    }
}

/** A row for an existing control (stream key field, mic delay) inside a [SettingsGroup]. */
@Composable
internal fun SettingsBox(content: @Composable ColumnScope.() -> Unit) = Column(RowPadding.fillMaxWidth(), content = content)

/**
 * "Advanced" (SWIRL-368): a card that opens the settings a new streamer does not need. Closed by
 * default; stays open across rotation.
 */
@Composable
internal fun SettingsAdvanced(supporting: String, content: @Composable ColumnScope.() -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
        SettingsCard {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 56.dp)
                    .clickable(role = Role.Button, onClick = { open = !open })
                    .semantics { stateDescription = if (open) "Open" else "Closed" }
                    .then(RowPadding),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RowText("Advanced", supporting, tag = null, modifier = Modifier.weight(1f))
                Icon(
                    if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                    contentDescription = null,
                    tint = SwTheme.colors.mutedForeground,
                )
            }
        }
        if (open) content()
    }
}

/** At the top of the settings while a stream runs (SWIRL-368). */
@Composable
internal fun LiveBanner() {
    Text(
        "You're live. Some changes wait until you stop.",
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
        modifier = Modifier.fillMaxWidth()
            .background(SwTheme.colors.colorThree.copy(alpha = 0.15f), RoundedCornerShape(Radius.lg))
            .padding(horizontal = Spacing.space4, vertical = Spacing.space3),
    )
}
