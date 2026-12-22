package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.camera.antiFlickerChoice

/**
 * White balance presets and anti-flicker (SWIRL-110). A choice applies to the running camera at
 * once and is kept across flips and app starts; a camera without that mode runs on auto. Anti-flicker
 * modes the camera lacks are disabled, with the reason (SWIRL-339).
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
internal fun ImageControls(state: CameraUiState, camera: CameraControl) {
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text("White balance", style = MaterialTheme.typography.bodySmall)
        WhiteBalance.entries.forEach { wb ->
            FilterChip(selected = state.whiteBalance == wb, onClick = { camera.setWhiteBalance(wb) }, label = { Text(wb.label) })
        }
    }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text("Anti-flicker", style = MaterialTheme.typography.bodySmall)
        val choice = antiFlickerChoice(state.antiFlicker, state.antibandingModes)
        AntiFlicker.entries.forEach { f ->
            FilterChip(
                selected = choice.shown == f,
                enabled = f !in choice.disabled,
                onClick = { camera.setAntiFlicker(f) },
                label = { Text(f.label) },
            )
        }
        choice.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
}
