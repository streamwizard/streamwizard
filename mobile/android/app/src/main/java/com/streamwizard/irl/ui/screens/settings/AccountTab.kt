package com.streamwizard.irl.ui.screens.settings

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.DeleteAccountDialog
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.auth.AccountUser
import com.streamwizard.irl.diagnostics.DiagnosticsBigFiles
import com.streamwizard.irl.ui.UserAvatar
import com.streamwizard.irl.ui.DevScreens
import com.streamwizard.irl.ui.screens.DeveloperSection
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The account actions, unchanged from the old settings screen (SWIRL-290), as callbacks from AppNavHost. */
class AccountActions(
    val onLogOut: suspend () -> Unit,
    /** Deletes the account (SWIRL-429), not cancelled by leaving the tab: true when handled (the caller signs out), false: "try again". */
    val onDeleteAccount: suspend () -> Boolean,
    /** A stream runs: Delete account is off. */
    val streaming: Boolean = false,
    val onOpenEventLog: () -> Unit,
    /** Battery help (SWIRL-303). */
    val onOpenBatteryHelp: () -> Unit,
    /** The event log through the share sheet (SWIRL-126). */
    val onShareEventLog: () -> Unit,
    /** "Record diagnostics" (SWIRL-497): saved, off by default. */
    val recordDiagnostics: Boolean = false,
    /** On: at once; off: after the user said yes (it deletes what was kept). */
    val onRecordDiagnostics: (Boolean) -> Unit = {},
    /** Opens the confirm screen of "Send diagnostics to StreamWizard". */
    val onOpenSendDiagnostics: () -> Unit = {},
    /** Starts the reset; it runs in the view model, [SettingsState.resetDone] says when it is done. */
    val onResetSettings: () -> Unit,
    /** Saves the developer switch (SWIRL-292): true after [DevScreens.TAPS] taps on App version, false from the Developer group. */
    val onDeveloperTools: (Boolean) -> Unit,
    /** Settings > Developer; null hides the group (developer switch off, SWIRL-292). */
    val developer: DeveloperActions?,
    /** Settings > Overlays > Edit layout (SWIRL-65): the live view with the layout canvas open. */
    val onEditLayout: () -> Unit = {},
)

/** The debug tools behind Settings > Developer (SWIRL-292: debug builds, or release with the developer switch on). */
class DeveloperActions(
    val onCheckApi: suspend () -> String,
    val onOpenSessionDebug: () -> Unit,
    val onOpenCameraTest: () -> Unit,
    val onOpenStreamTest: () -> Unit,
    /** False in debug builds, where the group is always there. */
    val canTurnOff: Boolean = true,
    /** Mic latency test (SWIRL-197): runs the probe, returns its result text. */
    val onMicLatencyTest: suspend () -> String = { "Mic latency test not available" },
)

@Composable
internal fun AccountTab(
    user: AccountUser?,
    resetDone: Boolean,
    actions: AccountActions,
    onExport: () -> String,
    onImport: (String) -> String,
    /** A note for the Settings snackbar (SWIRL-370). */
    onMessage: (String) -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    var loggingOut by remember { mutableStateOf(false) }
    var confirmLogOut by rememberSaveable { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    var confirmReset by rememberSaveable { mutableStateOf(false) }
    var confirmRecordOff by rememberSaveable { mutableStateOf(false) }
    var versionTaps by remember { mutableIntStateOf(0) }
    val context = LocalContext.current
    SettingsGroup("Signed in") {
        UserRow(user)
        SettingsDivider()
        SettingsActionRow(
            title = if (loggingOut) "Logging out…" else "Log out",
            enabled = !loggingOut && !deleting,
            destructive = true,
            chevron = false,
            onClick = { confirmLogOut = true },
        )
        SettingsDivider()
        SettingsActionRow(
            title = if (deleting) "Deleting…" else "Delete account",
            enabled = !deleting && !loggingOut && !actions.streaming,
            destructive = true,
            chevron = false,
            onClick = { confirmDelete = true },
            reason = if (actions.streaming) "Stop the stream first." else null,
        )
    }
    SettingsGroup("Support") {
        SettingsActionRow("Battery help", actions.onOpenBatteryHelp, supporting = "Stop the phone from closing the app.")
        SettingsDivider()
        SettingsActionRow("Event log", actions.onOpenEventLog, supporting = "What the app did, newest last.")
        SettingsDivider()
        SettingsActionRow("Share event log", actions.onShareEventLog, supporting = "Share the event log with any app.")
        SettingsDivider()
        SettingsSwitchRow(
            "Record diagnostics",
            actions.recordDiagnostics,
            { on -> if (on) actions.onRecordDiagnostics(true) else confirmRecordOff = true },
            supporting = "Keeps app logs on this phone to help support, from the next stream. Nothing leaves the phone until you send it.",
        )
        SettingsDivider()
        SettingsActionRow(
            "Send diagnostics to StreamWizard",
            actions.onOpenSendDiagnostics,
            supporting = "You see and choose what is sent first.",
        )
        SettingsDivider()
        CrashReportsRow()
    }
    SettingsFileGroup(onExport, onImport)
    SettingsGroup(
        "Reset",
        // Every holder is reset in memory too (SettingsViewModel.resetSettings): no restart needed.
        footer = if (resetDone) "Settings reset." else null,
    ) {
        SettingsActionRow(
            "Reset settings",
            { confirmReset = true },
            supporting = "Back to the defaults. You stay signed in.",
            chevron = false,
        )
    }
    SettingsGroup("About") {
        SettingsActionRow(
            "App version",
            onClick = {
                if (actions.developer == null && ++versionTaps >= DevScreens.TAPS) {
                    versionTaps = 0
                    actions.onDeveloperTools(true)
                    Toast.makeText(context, "Developer tools on", Toast.LENGTH_SHORT).show()
                }
            },
            value = BuildConfig.VERSION_NAME,
            chevron = false,
        )
    }
    actions.developer?.let { dev ->
        SettingsGroup("Developer") {
            SettingsBox { DeveloperSection(dev.onCheckApi, dev.onOpenSessionDebug, dev.onOpenCameraTest, dev.onOpenStreamTest, dev.onMicLatencyTest) }
            SettingsDivider()
            // SWIRL-497: not saved, like the other debug switches.
            var bigFiles by remember { mutableStateOf(DiagnosticsBigFiles.on) }
            SettingsSwitchRow(
                "Big files in diagnostics",
                bigFiles,
                { bigFiles = it; DiagnosticsBigFiles.on = it },
                supporting = "Adds frame timing traces to Send diagnostics. Off again after a restart.",
            )
            if (dev.canTurnOff) {
                SettingsDivider()
                SettingsActionRow("Turn off developer tools", { actions.onDeveloperTools(false) }, chevron = false)
            }
        }
    }
    if (confirmLogOut) {
        AlertDialog(
            onDismissRequest = { confirmLogOut = false },
            title = { Text("Log out?") },
            text = { Text("Your stream key and overlays are removed from this phone.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmLogOut = false
                        loggingOut = true
                        scope.launch {
                            try {
                                actions.onLogOut()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                onMessage("Could not log out. Try again.")
                            } finally {
                                loggingOut = false
                            }
                        }
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Log out") }
            },
            dismissButton = { TextButton(onClick = { confirmLogOut = false }) { Text("Cancel") } },
        )
    }
    if (confirmDelete) {
        DeleteAccountDialog(
            onConfirm = {
                if (!deleting) {
                    confirmDelete = false
                    deleting = true
                    scope.launch {
                        val deleted = try {
                            actions.onDeleteAccount()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            false
                        } finally {
                            deleting = false
                        }
                        if (!deleted) onMessage("Could not delete your account. Try again.")
                    }
                }
            },
            onDismiss = { confirmDelete = false },
        )
    }
    if (confirmRecordOff) {
        AlertDialog(
            onDismissRequest = { confirmRecordOff = false },
            title = { Text("Turn off diagnostics?") },
            text = { Text("The app logs, crash reports and cell ids kept on this phone are deleted. The event log stays.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmRecordOff = false
                    actions.onRecordDiagnostics(false)
                }) { Text("Turn off") }
            },
            dismissButton = { TextButton(onClick = { confirmRecordOff = false }) { Text("Cancel") } },
        )
    }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset settings?") },
            text = { ResetList(developer = actions.developer != null) },
            confirmButton = {
                TextButton(onClick = {
                    confirmReset = false
                    actions.onResetSettings()
                }) { Text("Reset") }
            },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun UserRow(user: AccountUser?) {
    val name = user?.displayName
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = Spacing.space4, vertical = Spacing.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        UserAvatar(name, user?.avatarUrl)
        Spacer(Modifier.width(Spacing.space3))
        Column(Modifier.weight(1f)) {
            Text(name ?: "Signed in", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                user?.email ?: "Twitch account",
                style = MaterialTheme.typography.bodyMedium,
                color = SwTheme.colors.mutedForeground,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * What Reset settings puts back, matching [SettingsViewModel.resetSettings] and
 * `Diagnostics.resetSettings` (the files it clears). Overlays, the stream key and the sign-in are
 * in other files and stay.
 */
private val RESET_ITEMS = listOf(
    "Video: bitrate, resolution, frame rate and codec",
    "Camera: start camera, stabilisation, image options, mirror, zoom options, orientation lock and picture-in-picture",
    "Audio: mic, noise reduction, mic delay and audio bitrate",
    "Network: link limits and ingest server",
    "Screen: guides, touch lock, °F, chat and keep screen on",
    "Chat settings: text size, what the chat shows and bots",
    "Recording on the phone",
)

@Composable
private fun ResetList(developer: Boolean) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.space1)) {
        Text("These go back to the defaults:")
        for (item in RESET_ITEMS + if (developer) listOf("Developer settings") else emptyList()) Text("•  $item")
        Spacer(Modifier.size(Spacing.space2))
        Text("You stay signed in. Your stream key, overlays and choice about crash reports are kept.")
    }
}
