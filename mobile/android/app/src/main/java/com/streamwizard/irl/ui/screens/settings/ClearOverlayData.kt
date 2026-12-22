package com.streamwizard.irl.ui.screens.settings

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue

internal const val CLEAR_OVERLAY_DATA = "Clear web overlay logins and data"
internal const val CLEAR_OVERLAY_DATA_LIVE = "Stop the stream first."

/**
 * SWIRL-389: a group in the Overlays tab's Advanced card. Clears the cookies and storage of every web overlay
 * page (the same as at log-out), after a confirm. Not while live: the stream overlay page could
 * lose its login mid-stream.
 */
@Composable
internal fun ClearOverlayDataGroup(live: Boolean, onClear: () -> Unit) {
    var confirm by rememberSaveable { mutableStateOf(false) }
    SettingsGroup("Overlay pages") {
        SettingsActionRow(
            CLEAR_OVERLAY_DATA,
            { confirm = true },
            supporting = if (live) CLEAR_OVERLAY_DATA_LIVE else "Overlays that need a login ask for it again.",
            enabled = !live,
            destructive = true,
            chevron = false,
        )
    }
    // A stream that starts while the dialog is open closes it, for good.
    LaunchedEffect(live) { if (live) confirm = false }
    if (confirm && !live) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text("Clear overlay data?") },
            text = { Text("Logins, cookies and saved data of all web overlay pages are removed. Your overlay list stays.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirm = false
                        onClear()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Clear") }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } },
        )
    }
}
