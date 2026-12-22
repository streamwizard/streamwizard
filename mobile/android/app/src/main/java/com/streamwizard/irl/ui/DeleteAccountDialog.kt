package com.streamwizard.irl.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.streamwizard.irl.ui.theme.Spacing

/**
 * What an account delete removes, in the user's words. Keep in step with the rest-api delete
 * (`delete_user_data` and the R2 purge in apps/rest-api/src/modules/account/delete.ts).
 */
internal val DELETED_DATA = listOf(
    "Clips, clip folders and VODs",
    "Overlays, scenes and widgets",
    "Uploaded media",
    "Bot commands and settings",
    "Stream history and stats",
    "Twitch and Discord connections",
)

/** Confirm for Delete account (SWIRL-429), shared by Settings > Account and the web-setup screen. */
@Composable
internal fun DeleteAccountDialog(onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Delete account?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
                Text("This deletes your StreamWizard account and everything in it, on the website too:")
                DELETED_DATA.forEach { Text("•  $it") }
                Text("This cannot be undone.", fontWeight = FontWeight.SemiBold)
                Text(
                    "A paid plan is not cancelled by this. Cancel it on the website first.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) { Text("Delete everything") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
