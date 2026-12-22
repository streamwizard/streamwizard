package com.streamwizard.irl.ui.screens.settings

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.net.relay.RelayFinder
import com.streamwizard.irl.net.relay.RelayModeState
import com.streamwizard.irl.net.relay.RelayService
import com.streamwizard.irl.ui.theme.BackTopBar
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay

/**
 * Relay mode (SWIRL-72), on the second phone: Start makes it a relay ([RelayService]) that a
 * camera phone finds under Settings > Network > Relay phone. Shows the camera, its own mobile data
 * and what it forwards.
 */
@Composable
fun RelayModeScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val state by RelayService.state.collectAsState()
    // Before Android 13 Wi-Fi Direct needs Location on: said here, before the service starts.
    var note by remember { mutableStateOf<String?>(null) }
    // shortcut: kept for the process only, not saved; save it if a phone 2 without SIM becomes a real setup.
    var wifiUpstream by remember { mutableStateOf(RelayService.lastWifiUpstream) }
    val start = {
        note = if (RelayFinder.locationOff(context)) RelayFinder.LOCATION_OFF else null
        if (note == null) RelayService.start(context, wifiUpstream)
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        // Notifications are optional; nearby devices (location before 13) are not.
        if (RelayFinder.granted(context)) start() else note = RelayFinder.NOT_GRANTED
    }
    val rate = forwardRate(state)
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(horizontal = Spacing.space2)) {
        BackTopBar("Relay mode", onBack)
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
            SettingsGroup("Relay", footer = "Keep this phone near the camera phone. It sends the stream over its own mobile data; it never sees your stream key.") {
                SettingsSwitchRow(
                    "Relay mode",
                    state.running,
                    { on ->
                        when {
                            !on -> RelayService.stop(context)
                            RelayFinder.granted(context) -> start()
                            else -> launcher.launch(RelayFinder.permissions + notificationPermission())
                        }
                    },
                    supporting = note ?: state.message ?: state.host.problem ?: relayModeText(state),
                )
                if (BuildConfig.DEBUG) {
                    SettingsDivider()
                    SettingsSwitchRow(
                        "Relay upstream: Wi-Fi (debug)",
                        if (state.running) state.wifiUpstream else wifiUpstream,
                        { wifiUpstream = it },
                        supporting = "For a phone without a SIM. Set before relay mode starts.",
                        enabled = !state.running,
                    )
                }
            }
            if (state.running) {
                val s = state.host.status
                SettingsGroup("Status") {
                    InfoRow("Camera phone", if (state.host.cameraConnected) "Connected" else "Waiting")
                    SettingsDivider()
                    InfoRow(if (state.wifiUpstream) "Wi-Fi upstream" else "Mobile data", if (s.cellularUp) "On" else "Off")
                    SettingsDivider()
                    InfoRow("Carrier", s.carrier.ifBlank { "—" })
                    SettingsDivider()
                    InfoRow("Signal", s.signal?.let { "$it/4" } ?: "—")
                    SettingsDivider()
                    InfoRow("To ingest", "${rate.first} kbps")
                    SettingsDivider()
                    InfoRow("To camera", "${rate.second} kbps")
                    if (s.drops > 0) {
                        SettingsDivider()
                        InfoRow("Dropped", "${s.drops}")
                    }
                }
            }
        }
    }
}

/** The switch's line while there is no error. */
internal fun relayModeText(s: RelayModeState): String = when {
    !s.running -> "Off"
    !s.ready -> "Starting…"
    s.host.cameraConnected && s.host.status.forwarding -> "Forwarding the stream"
    s.host.cameraConnected -> "Camera phone connected"
    else -> "Waiting for the camera phone"
}

/** kbps up (to the ingest) and down (to the camera), from the counters once a second. */
@Composable
private fun forwardRate(state: RelayModeState): Pair<Long, Long> {
    var rate by remember { mutableStateOf(0L to 0L) }
    val latest by rememberUpdatedState(state.host.status)
    LaunchedEffect(state.running) {
        var up = latest.upBytes
        var down = latest.downBytes
        while (state.running) {
            delay(1_000)
            val s = latest
            rate = (s.upBytes - up).coerceAtLeast(0) * 8 / 1_000 to (s.downBytes - down).coerceAtLeast(0) * 8 / 1_000
            up = s.upBytes
            down = s.downBytes
        }
    }
    return rate
}

@Composable
private fun InfoRow(title: String, value: String) {
    Row(RowPadding, verticalAlignment = Alignment.CenterVertically) {
        RowText(title, null, null, Modifier.weight(1f))
        Text(value, style = MaterialTheme.typography.bodyMedium, color = SwTheme.colors.mutedForeground)
    }
}

private fun notificationPermission(): Array<String> =
    if (Build.VERSION.SDK_INT >= 33) arrayOf(Manifest.permission.POST_NOTIFICATIONS) else emptyArray()
