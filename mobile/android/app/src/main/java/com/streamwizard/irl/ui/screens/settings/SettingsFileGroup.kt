package com.streamwizard.irl.ui.screens.settings

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.settings.BadSettingsFile
import com.streamwizard.irl.settings.SettingsBackupFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Export and import of the settings as a file (SWIRL-127), through the system file picker
 * (Storage Access Framework): no storage permission. [onExport] gives the file text,
 * [onImport] applies a file's text and returns the message to show.
 */
@Composable
internal fun SettingsFileGroup(onExport: () -> String, onImport: (String) -> String) {
    val resolver = LocalContext.current.contentResolver
    val scope = rememberCoroutineScope()
    var note by rememberSaveable { mutableStateOf<String?>(null) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(SettingsBackupFile.MIME)) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val text = onExport()
        scope.launch {
            val saved = withContext(Dispatchers.IO) {
                runCatching { resolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) } }.isSuccess
            }
            note = if (saved) "Settings saved to the file." else "Could not save the file."
        }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val text = withContext(Dispatchers.IO) { runCatching { resolver.openInputStream(uri)!!.use(SettingsBackupFile::readLimited) } }
            note = text.fold(onImport) { e -> (e as? BadSettingsFile)?.message ?: "Could not read the file." }
        }
    }
    SettingsGroup("Settings file", footer = note) {
        SettingsActionRow(
            "Export settings",
            { save.launch(SettingsBackupFile.FILE_NAME) },
            supporting = "Save your settings to a file, to use on another phone. No keys or passwords.",
            chevron = false,
        )
        SettingsDivider()
        SettingsActionRow(
            "Import settings",
            // Some file apps report a .json file as octet-stream or plain text.
            { open.launch(arrayOf(SettingsBackupFile.MIME, "application/octet-stream", "text/plain")) },
            supporting = "Load settings from a file. You stay signed in.",
            chevron = false,
        )
    }
}
