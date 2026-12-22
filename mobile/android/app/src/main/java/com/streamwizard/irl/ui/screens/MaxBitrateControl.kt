package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.settings.MaxVideoBitrate

/** "Max video bitrate: 6 Mbit/s, up to about 3.0 GB per hour" (SWIRL-118). */
fun maxBitrateText(kbps: Int, audioKbps: Int = AudioBitrate.DEFAULT_KBPS): String =
    "Max video bitrate: ${MaxVideoBitrate.label(kbps)}, ${MaxVideoBitrate.dataUseText(kbps, audioKbps)}"

/**
 * The streamer's maximum video bitrate (SWIRL-118): one chip per step, saved on the phone and
 * changeable while live (the encoder follows within one `setParameters`, no reconnect), with the
 * data use an hour at that maximum.
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
fun MaxBitrateControl(
    maxKbps: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    audioKbps: Int = AudioBitrate.DEFAULT_KBPS,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(maxBitrateText(maxKbps, audioKbps), style = MaterialTheme.typography.bodySmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (step in MaxVideoBitrate.STEPS_KBPS) {
                FilterChip(
                    selected = step == maxKbps,
                    onClick = { onSelect(step) },
                    label = { Text(MaxVideoBitrate.label(step)) },
                )
            }
        }
    }
}
