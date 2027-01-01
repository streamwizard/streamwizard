package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.crash.CrashReportSettings
import com.streamwizard.irl.crash.CrashReporting

/** The switch for crash reports (SW-1186). The privacy policy names it by this title. */
@Composable
internal fun CrashReportsRow() {
    val context = LocalContext.current
    var on by remember { mutableStateOf(CrashReportSettings.isOn(context)) }
    SettingsSwitchRow(
        "Send crash reports",
        on,
        {
            on = it
            CrashReporting.setOn(context, it)
        },
        supporting = "When the app crashes, we get the error and your phone model, so we can fix it. Never your stream key or location.",
    )
}
