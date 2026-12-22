package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.media.camera.CameraPower
import com.streamwizard.irl.media.camera.CameraPowerSwitches
import com.streamwizard.irl.media.camera.PowerCaptureStyle
import com.streamwizard.irl.ui.screens.settings.SettingsChoiceRow
import com.streamwizard.irl.ui.screens.settings.SettingsSwitchRow
import com.streamwizard.irl.ui.theme.Spacing

/** SWIRL-475: the camera power test switches (debug builds only); each applies at the next camera start. */
@Composable
fun CameraPowerSection() {
    val context = LocalContext.current
    var p by remember { mutableStateOf(CameraPowerSwitches.read(context)) }
    val set: (CameraPower) -> Unit = { p = it; CameraPowerSwitches.save(context, it) }
    Column {
        Text("Camera power (test)", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = Spacing.space4))
        Text("From the next camera start. Logcat tag CamPower shows what the camera got.", style = MaterialTheme.typography.bodySmall)
        SettingsChoiceRow(
            title = "Capture style",
            options = PowerCaptureStyle.entries,
            selected = p.captureStyle,
            label = { it.label },
            onSelect = { set(p.copy(captureStyle = it)) },
            supporting = "Today: record template + VIDEO_RECORD. Video call: VIDEO_CALL use case where offered. Preview: preview template, no use case.",
        )
        SettingsChoiceRow(
            title = "Frame rate before live",
            options = listOf(null, 24, 15),
            selected = p.preLiveFps,
            label = { it?.toString() ?: "Same" },
            onSelect = { set(p.copy(preLiveFps = it)) },
            supporting = "Go live restarts the camera at the stream's rate.",
        )
        SettingsSwitchRow(
            title = "No encoder before live",
            checked = p.noEncoderBeforeLive,
            onCheckedChange = { set(p.copy(noEncoderBeforeLive = it)) },
            supporting = "Only the small preview output before live; go live restarts the camera with the encoder.",
        )
        SettingsSwitchRow(
            title = "Samsung live HDR off",
            checked = p.liveHdrOff,
            onCheckedChange = { set(p.copy(liveHdrOff = it)) },
        )
        SettingsSwitchRow(
            title = "Physical main camera",
            checked = p.physicalMain,
            onCheckedChange = { set(p.copy(physicalMain = it)) },
            supporting = "Test only: lens switching by zoom may break while on.",
        )
        SettingsSwitchRow(
            title = "Drop hidden preview output",
            checked = p.dropHiddenPreview,
            onCheckedChange = { set(p.copy(dropHiddenPreview = it)) },
            supporting = "While live without the GL stage: the camera's preview output goes while no preview shows (rebuilds the camera session).",
        )
    }
}
