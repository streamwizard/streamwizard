package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.pipFormatReason
import com.streamwizard.irl.settings.VideoFormat

/**
 * Picture-in-picture on the Video tab (SWIRL-347): on/off and which camera is big; place and look
 * are per layout in the layout canvas (SWIRL-514).
 * Greyed out with the reason on a phone that cannot run two cameras at once.
 */
@Composable
internal fun PipOptions(pip: PipControl, format: VideoFormat) {
    val st by pip.state.collectAsState()
    val s = st.settings
    SettingsGroup("Picture-in-picture", footer = "Back and front camera in one stream. Place, size and shape: Edit overlay layout on the live screen.") {
        // The saved format, not the last started one: it is what the next stream uses.
        val reason = st.availability.reason ?: pipFormatReason(format.frameRate.fps, format.resolution.size)
        if (reason != null) {
            SettingsActionRow("Picture-in-picture", onClick = {}, supporting = reason, enabled = false, chevron = false)
            return@SettingsGroup
        }
        SettingsSwitchRow(
            "Picture-in-picture",
            st.on,
            pip::setEnabled,
            supporting = st.message ?: "Lens switching is off while it is on.",
        )
        SettingsDivider()
        SettingsChoiceRow(
            "Big picture",
            listOf(false, true),
            s.frontBig,
            { if (it) "Front camera" else "Back camera" },
            { if (it != s.frontBig) pip.swap() },
        )
    }
}
