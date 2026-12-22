package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState

/**
 * Stabilisation and noise reduction (SWIRL-112): EIS and OIS switches and the noise reduction
 * choice, limited to what the current camera offers. Changes apply live to the running camera.
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
internal fun StabilisationControls(state: CameraUiState, camera: CameraControl) {
    val p = state.processing
    val support = state.processingSupport
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (support.electronicStabilization) {
            SwitchRow(
                "Electronic stabilisation (applies at next stream start)",
                p.electronicStabilization,
                { on -> camera.updateProcessing { it.copy(electronicStabilization = on) } },
            )
        } else {
            Text("Electronic stabilisation: not offered by this camera", style = MaterialTheme.typography.bodySmall)
        }
        if (support.opticalStabilization) {
            SwitchRow("Optical stabilisation", p.opticalStabilization, { on -> camera.updateProcessing { it.copy(opticalStabilization = on) } })
        }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Noise reduction", style = MaterialTheme.typography.bodySmall, modifier = Modifier.align(Alignment.CenterVertically))
        support.noiseReduction.forEach { nr ->
            FilterChip(selected = nr == p.noiseReduction, onClick = { camera.updateProcessing { it.copy(noiseReduction = nr) } }, label = { Text(nr.label) })
        }
    }
}
