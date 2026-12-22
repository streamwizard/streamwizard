package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import com.streamwizard.irl.settings.LiveViewSettings

/**
 * The former Screen tab, under Advanced on the Video tab (SWIRL-368). All saved: orientation and
 * keep screen on (SWIRL-310), framing guides and touch lock (SWIRL-121), temperature unit (SWIRL-350).
 */
@Composable
internal fun DisplayOptions(
    state: SettingsState,
    onOrientationLock: (Boolean) -> Unit,
    onKeepScreenOn: (Boolean) -> Unit,
    onLiveView: ((LiveViewSettings) -> LiveViewSettings) -> Unit,
) {
    SettingsGroup("Display") {
        SettingsChoiceRow(
            "Orientation",
            listOf(false, true),
            state.orientationLock,
            // "Landscape", not "Landscape lock": short enough for chips (choiceStyle).
            { if (it) "Landscape" else "Auto" },
            onOrientationLock,
            supporting = "Landscape locks the camera view sideways. The stream itself is always landscape.",
        )
        SettingsDivider()
        SettingsSwitchRow(
            "Keep screen on",
            state.keepScreenOn,
            onKeepScreenOn,
            supporting = "While the camera view is open. Always on while live.",
        )
        SettingsDivider()
        SettingsSwitchRow(
            "Framing guides",
            state.liveView.framingGuides,
            { v -> onLiveView { it.copy(framingGuides = v) } },
            supporting = "Rule-of-thirds lines on the camera view.",
        )
        SettingsDivider()
        SettingsChoiceRow(
            "Temperature",
            listOf(false, true),
            state.liveView.fahrenheit,
            { if (it) "°F" else "°C" },
            { v -> onLiveView { it.copy(fahrenheit = v) } },
            supporting = "The phone temperature on the camera view and home screen.",
        )
    }
    SettingsGroup("While live") {
        SettingsSwitchRow(
            "Touch lock",
            state.liveView.touchLockWhileLive,
            { v -> onLiveView { it.copy(touchLockWhileLive = v) } },
            supporting = "Ignore touches in your pocket; hold to unlock.",
        )
        SettingsDivider()
        SettingsChoiceRow(
            "Hide controls after",
            LiveViewSettings.HIDE_CONTROLS_CHOICES_S,
            state.liveView.hideControlsAfterS,
            { if (it == 0) "Off" else "$it s" },
            { v -> onLiveView { it.copy(hideControlsAfterS = v) } },
            supporting = "No touch for this long while live: only the picture and key plates stay. A tap brings the controls back.",
        )
    }
}
