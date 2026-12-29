package com.streamwizard.irl.ui.theme

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val OnLive = Color(0xFF0A0A0A)

/** The "LIVE" pill: wizard purple, never red. Before live the live view shows it grey as "OFFLINE". */
@Composable
fun LiveIndicator(modifier: Modifier = Modifier, text: String = "LIVE", color: Color = SwTheme.colors.colorThree) {
    Row(
        modifier = modifier.heightIn(min = 24.dp)
            .background(color, CircleShape)
            .padding(horizontal = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(7.dp).background(OnLive, CircleShape))
        Text(
            text,
            color = OnLive,
            style = TextStyle(fontFamily = Geist, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = 0.72.sp),
        )
    }
}

enum class Status { Good, Warn, Bad }

/** Icon + word in the status colour: the state is never shown by colour alone. */
@Composable
fun StatusPill(status: Status, text: String, modifier: Modifier = Modifier) {
    val (color, icon) = when (status) {
        Status.Good -> SwTheme.colors.statusGood to Icons.Filled.Check
        Status.Warn -> SwTheme.colors.statusWarn to Icons.Filled.Warning
        Status.Bad -> SwTheme.colors.statusBad to Icons.Filled.Close
    }
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
        Text(text, color = color, style = SwTheme.type.stat)
    }
}

/** Plate behind controls that sit on the live picture. */
@Composable
fun ScrimPlate(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(
        modifier = modifier.background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg))
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) { content() }
}

/** Round 56dp toggle for the live rail (never under 48dp). Off: icon only; on: light fill. */
@Composable
fun OverlayButton(
    icon: ImageVector,
    contentDescription: String,
    checked: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val onScrim = SwTheme.colors.onScrim
    IconToggleButton(
        checked = checked,
        onCheckedChange = { onClick() },
        modifier = modifier.size(56.dp),
        enabled = enabled,
        colors = IconButtonDefaults.iconToggleButtonColors(
            containerColor = Color.Transparent,
            contentColor = onScrim,
            checkedContainerColor = onScrim,
            checkedContentColor = OnLive,
        ),
    ) {
        Icon(icon, contentDescription = contentDescription, modifier = Modifier.size(24.dp))
    }
}

/** Screen title row: back arrow, title, and optional [actions] at the end. */
@Composable
fun BackTopBar(title: String, onBack: () -> Unit, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {}) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack, modifier = Modifier.size(Spacing.space12)) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
        }
        Spacer(Modifier.width(Spacing.space1))
        Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
        actions()
    }
}

@Preview
@Composable
private fun LiveIndicatorPreview() = StreamWizardTheme { LiveIndicator() }

@Preview(backgroundColor = 0xFF0A0A0A, showBackground = true)
@Composable
private fun StatusPillPreview() = StreamWizardTheme {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        StatusPill(Status.Good, "Good")
        StatusPill(Status.Warn, "Weak")
        StatusPill(Status.Bad, "Lost")
    }
}

@Preview(backgroundColor = 0xFF5A6E7A, showBackground = true)
@Composable
private fun OverlayButtonPreview() = StreamWizardTheme {
    ScrimPlate {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OverlayButton(Icons.Filled.Close, "Off", checked = false, onClick = {})
            OverlayButton(Icons.Filled.Check, "On", checked = true, onClick = {})
        }
    }
}
