package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.stream.HotspotHelperService

/** Phone 2 of the hotspot relay (SWIRL-43): the switch starts and stops [HotspotHelperService]. */
@Composable
internal fun HotspotHelperGroup() {
    val context = LocalContext.current
    val running by HotspotHelperService.running.collectAsState()
    SettingsGroup("Second phone") {
        SettingsSwitchRow(
            "Hotspot helper (phone 2)",
            running,
            { on -> if (on) HotspotHelperService.start(context) else HotspotHelperService.stop(context) },
            supporting = "Turn on your hotspot, let the camera phone join it.",
        )
    }
}
