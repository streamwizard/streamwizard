package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import com.streamwizard.irl.power.PipeBitrateMode
import com.streamwizard.irl.power.PipePower
import com.streamwizard.irl.power.PipePowerReadout
import com.streamwizard.irl.power.PipePowerSwitches
import com.streamwizard.irl.power.PipeWifiLock
import com.streamwizard.irl.ui.screens.settings.SettingsChoiceRow
import com.streamwizard.irl.ui.screens.settings.SettingsSwitchRow
import com.streamwizard.irl.ui.theme.Spacing
import kotlinx.coroutines.delay

/** SWIRL-476: the pipeline power test switches and the last read-out (debug builds only); switches apply at the next stream start. */
@Composable
fun PipePowerSection() {
    val context = LocalContext.current
    var p by remember { mutableStateOf(PipePowerSwitches.read(context)) }
    val set: (PipePower) -> Unit = { p = it; PipePowerSwitches.save(context, it) }
    Column {
        Text("Pipeline power (test)", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = Spacing.space4))
        Text(
            "Encoder and overlay switches: from the next camera start (leave and reopen the live screen). Sender, Wi-Fi lock, sustained: " +
                "from the next Go live. Logcat tag PipePower; any value over adb (PipePowerReceiver).",
            style = MaterialTheme.typography.bodySmall,
        )
        SettingsChoiceRow("Bitrate mode", PipeBitrateMode.entries, p.bitrateMode, { it.label }, { set(p.copy(bitrateMode = it)) })
        SettingsSwitchRow("Realtime priority", p.realtimePriority, { set(p.copy(realtimePriority = it)) })
        SettingsSwitchRow("Low latency", p.lowLatency, { set(p.copy(lowLatency = it)) }, supporting = "Only where the encoder lists it.")
        SettingsSwitchRow("Operating rate = fps", p.operatingRate, { set(p.copy(operatingRate = it)) })
        SettingsChoiceRow(
            "Keyframe interval",
            listOf(0, 2, 10, 60, 3600),
            p.keyframeIntervalS,
            { if (it == 0) "Today (2 s)" else "$it s" },
            { set(p.copy(keyframeIntervalS = it)) },
        )
        SettingsChoiceRow("Wi-Fi lock", PipeWifiLock.entries, p.wifiLock, { it.label }, { set(p.copy(wifiLock = it)) })
        SettingsSwitchRow("Sustained performance", p.sustainedPerformance, { set(p.copy(sustainedPerformance = it)) })
        SettingsSwitchRow("Overlay repaint on change", p.overlayRepaintOnChange, { set(p.copy(overlayRepaintOnChange = it)) })
        SettingsChoiceRow("Sender probe interval", listOf(0, 250, 1000), p.probeIntervalMs, { if (it == 0) "Default" else "$it ms" }, { set(p.copy(probeIntervalMs = it)) })
        SettingsSwitchRow("Sender audio copies", p.audioCopies, { set(p.copy(audioCopies = it)) })
        SettingsChoiceRow("Sender wake quantum", listOf(-1, 1000, 5000), p.wakeQuantumUs, { if (it < 0) "Default" else "$it µs" }, { set(p.copy(wakeQuantumUs = it)) })
        SettingsSwitchRow("Sender standby silent", p.standbySilent, { set(p.copy(standbySilent = it)) }, supporting = "SWIRL-477: idle link stays quiet while another is healthy.")
        SettingsSwitchRow("Cellular on demand", p.cellularOnDemand, { set(p.copy(cellularOnDemand = it)) }, supporting = "SWIRL-477: mobile data only when Wi-Fi is missing or bad.")
        ReadoutPanel()
    }
}

/** The last `cpu` top 5 and `sys` record, refreshed every 2 s while shown. */
@Composable
private fun ReadoutPanel() {
    var text by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        while (true) {
            val cpu = PipePowerReadout.lastCpu
            text = if (cpu == null) "No read-out yet (starts with a stream)." else cpu.line(top = 5).replace(' ', '\n') + "\n" + PipePowerReadout.lastSys
            delay(2_000)
        }
    }
    Text(text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = Spacing.space2))
}
