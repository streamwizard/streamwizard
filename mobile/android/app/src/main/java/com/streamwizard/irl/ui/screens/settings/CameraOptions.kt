package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.NoiseReduction
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance

/**
 * Camera options on the Video tab: white balance, anti-flicker, image noise reduction (SWIRL-110,
 * SWIRL-112), infinity focus (SWIRL-436) and the zoom and mirror switches (SWIRL-107, SWIRL-108). They were only on the
 * Camera test and Stream test screens, which are debug-only since SWIRL-292.
 */
@Composable
internal fun CameraOptions(
    camera: CameraUiState,
    onWhiteBalance: (WhiteBalance) -> Unit,
    onAntiFlicker: (AntiFlicker) -> Unit,
    onNoiseReduction: (NoiseReduction) -> Unit,
    onMirrorFront: (Boolean) -> Unit,
    onVolumeKeys: (VolumeKeyAction) -> Unit,
    onKeepZoom: (Boolean) -> Unit,
    onInfinityFocus: (Boolean) -> Unit,
) {
    SettingsGroup("Image") {
        SettingsChoiceRow("White balance", WhiteBalance.entries, camera.whiteBalance, { it.label }, onWhiteBalance)
        SettingsDivider()
        SettingsChoiceRow(
            "Anti-flicker",
            AntiFlicker.entries,
            camera.antiFlicker,
            { it.label },
            onAntiFlicker,
            supporting = "Stops stripes under lamps. Europe: 50 Hz. US: 60 Hz.",
        )
        // Only the modes this camera has; the saved one shows even when the camera does not list it.
        val modes = (camera.processingSupport.noiseReduction + camera.processing.noiseReduction).distinct()
        if (modes.size > 1) {
            SettingsDivider()
            SettingsChoiceRow("Image noise reduction", modes, camera.processing.noiseReduction, { it.label }, onNoiseReduction)
        }
    }
    SettingsGroup("Camera controls") {
        SettingsSwitchRow(
            "Mirror front camera",
            camera.mirrorFrontPreview,
            onMirrorFront,
            // The note says when this Android version cannot mirror (as the camera test screen did).
            supporting = listOfNotNull("Only on your screen. The stream is never mirrored.", camera.mirrorSupport.note).joinToString("\n"),
        )
        SettingsDivider()
        SettingsChoiceRow(
            "Volume keys",
            VolumeKeyAction.entries,
            camera.volumeKeys,
            { it.label },
            onVolumeKeys,
            supporting = "On the camera view, also while live.",
        )
        SettingsDivider()
        SettingsSwitchRow("Keep zoom on camera switch", camera.keepZoomOnSwitch, onKeepZoom)
        SettingsDivider()
        // Saved per phone, applied per lens: greyed on a fixed-focus lens, on again on the next lens that can.
        val manual = camera.focusSupport.manualFocus
        SettingsSwitchRow(
            "Infinity focus",
            camera.infinityFocus,
            onInfinityFocus,
            supporting = if (manual) "Focus stays far away: no hunting through a window or at night. Tap still sets exposure." else if (camera.current == null) "Shown once the camera is open." else FIXED_FOCUS,
            enabled = manual,
        )
    }
}

private const val FIXED_FOCUS = "This lens has fixed focus."
