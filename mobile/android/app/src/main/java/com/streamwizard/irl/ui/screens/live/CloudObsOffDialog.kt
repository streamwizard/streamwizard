package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/**
 * SWIRL-416: Go live while Cloud OBS is off asks first. [onStartObs] only starts Cloud OBS: the phone does not go live
 * until the streamer taps Go live again (SWIRL-417). Shown only while [CloudObsView.canStart].
 */
@Composable
internal fun CloudObsOffDialog(onStartObs: () -> Unit, onGoAnyway: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Cloud OBS is off") },
        text = { Text("Viewers won't see you until it runs.") },
        // Long labels: stacked full width, not side by side.
        confirmButton = {
            Column(Modifier.fillMaxWidth()) {
                TextButton(onClick = onStartObs, Modifier.fillMaxWidth()) { Text("Start OBS") }
                TextButton(onClick = onGoAnyway, Modifier.fillMaxWidth()) { Text("Go live anyway") }
                TextButton(onClick = onDismiss, Modifier.fillMaxWidth()) { Text("Cancel") }
            }
        },
    )
}
