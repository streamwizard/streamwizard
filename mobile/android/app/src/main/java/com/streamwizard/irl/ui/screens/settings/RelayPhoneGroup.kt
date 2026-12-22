package com.streamwizard.irl.ui.screens.settings

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.net.relay.RelayFinder
import com.streamwizard.irl.net.relay.RelayStatus

/**
 * Network tab (SWIRL-72): a second phone's mobile data as an extra link. This phone finds relay
 * phones over Wi-Fi Direct and connects to one; "Relay mode" makes this phone the relay instead.
 */
@Composable
internal fun RelayPhoneGroup(finder: RelayFinder, onOpenRelayMode: () -> Unit) {
    val context = LocalContext.current
    val found by finder.found.collectAsState()
    val message by finder.message.collectAsState()
    val connected by finder.client.connected.collectAsState()
    val status by finder.client.status.collectAsState()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (RelayFinder.granted(context)) finder.find() else finder.say(RelayFinder.NOT_GRANTED)
    }
    SettingsGroup("Relay phone", footer = "A second phone adds its mobile data as an extra link. On that phone, open Relay mode.") {
        if (connected) {
            SettingsActionRow(finder.picked?.name ?: "Relay phone", onClick = {}, supporting = relayPhoneText(status), chevron = false)
            SettingsDivider()
            SettingsActionRow("Disconnect", onClick = finder::disconnect, chevron = false, destructive = true)
        } else {
            SettingsActionRow(
                "Find relay phones",
                onClick = { if (RelayFinder.granted(context)) finder.find() else launcher.launch(RelayFinder.permissions) },
                supporting = message,
                chevron = false,
            )
            for (phone in found) {
                SettingsDivider()
                SettingsActionRow(phone.name, onClick = { finder.connect(phone) }, value = "Connect", chevron = false)
            }
        }
        SettingsDivider()
        SettingsActionRow("Relay mode", onClick = onOpenRelayMode, supporting = "Use this phone as the relay.")
    }
}

/** The connected relay phone's line: its mobile data, carrier and signal, or that it is still answering. */
internal fun relayPhoneText(s: RelayStatus?): String = when {
    s == null -> "Connecting…"
    !s.cellularUp -> "No mobile data on the relay phone"
    else -> listOfNotNull("Mobile data on", s.carrier.ifBlank { null }, s.signal?.let { "signal $it/4" }).joinToString(" · ")
}
