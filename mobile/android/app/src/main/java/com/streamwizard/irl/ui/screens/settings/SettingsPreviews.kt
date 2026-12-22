package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.ui.theme.StreamWizardTheme

// Fake state, no ViewModel: the tabs take plain state and lambdas.
private val previewState = SettingsState(maxBitrateKbps = 6_000, streamRunning = true)

@Composable
private fun VideoTabPreviewBody(state: SettingsState) = SettingsTabColumn(state.streamRunning) {
    VideoTab(state, {}, {}, {})
    SettingsAdvanced("Exact bitrate, resolution, camera image, picture-in-picture, recording and screen.") {}
}

@Preview(name = "Video tab, portrait", widthDp = 360, heightDp = 760, showBackground = true, backgroundColor = 0xFF0A0A0A)
@Composable
private fun VideoTabPortraitPreview() = StreamWizardTheme(darkTheme = true) {
    SettingsShell(landscape = false, onBack = {}) { VideoTabPreviewBody(previewState) }
}

@Preview(name = "Video tab, landscape", widthDp = 800, heightDp = 360, showBackground = true, backgroundColor = 0xFF0A0A0A)
@Composable
private fun VideoTabLandscapePreview() = StreamWizardTheme(darkTheme = true) {
    SettingsShell(landscape = true, onBack = {}) { VideoTabPreviewBody(previewState) }
}

@Preview(name = "Video tab advanced, light, custom bitrate", widthDp = 360, heightDp = 1400, showBackground = true)
@Composable
private fun VideoAdvancedPreview() = StreamWizardTheme(darkTheme = false) {
    val state = SettingsState(maxBitrateKbps = 4_000)
    SettingsTabColumn(streamRunning = false) {
        VideoTab(state, {}, {}, {})
        VideoAdvanced(state, {}, {})
        DisplayOptions(state, {}, {}, {})
    }
}

@Preview(name = "Network tab, all links off", widthDp = 360, heightDp = 900, showBackground = true, backgroundColor = 0xFF0A0A0A)
@Composable
private fun NetworkTabPreview() = StreamWizardTheme(darkTheme = true) {
    val off = LinkTransport.entries.fold(LinkLimits()) { l, t -> l.with(t, 0) }
    SettingsTabColumn(streamRunning = false) { NetworkTab(SettingsState(linkLimits = off), { _, _ -> }, {}, {}, {}, {}, {}) }
}
