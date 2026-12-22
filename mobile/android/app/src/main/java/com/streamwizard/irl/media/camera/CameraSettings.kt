package com.streamwizard.irl.media.camera

import android.content.Context
import androidx.core.content.edit

/**
 * Camera choices saved on the phone (SWIRL-107). Nothing secret: a lens key and switches.
 *
 * - [startLensKey]: [LensOption.key] of the camera a stream starts with; null = the back main
 *   camera.
 * - [mirrorFrontPreview]: mirror the front camera's preview like a mirror (the stream is never
 *   mirrored).
 * - [volumeKeys] (SWIRL-108, SWIRL-435): what the volume keys do while a camera screen is shown;
 *   off by default, since they normally set the volume.
 * - [keepZoomOnSwitch] (SWIRL-108): a flip keeps the zoom factor instead of resetting it.
 * - [orientationLock] (SWIRL-113): false = the stream follows the phone between both landscape
 *   directions live; true = the direction at stream start is kept until the stream ends.
 * - [whiteBalance], [antiFlicker] (SWIRL-110): auto by default.
 * - [processing] (SWIRL-112): electronic and optical stabilisation (on by default) and noise
 *   reduction (camera default); applied only where the camera lists the mode.
 * - [infinityFocus] (SWIRL-436): AF off, lens at infinity, on every lens that can
 *   ([FocusExposureSupport.manualFocus]); off by default.
 */
data class CameraSettings(
    val startLensKey: String? = null,
    val mirrorFrontPreview: Boolean = true,
    val volumeKeys: VolumeKeyAction = VolumeKeyAction.OFF,
    val keepZoomOnSwitch: Boolean = false,
    val orientationLock: Boolean = false,
    val whiteBalance: WhiteBalance = WhiteBalance.AUTO,
    val antiFlicker: AntiFlicker = AntiFlicker.AUTO,
    val processing: ProcessingSettings = ProcessingSettings(),
    val infinityFocus: Boolean = false,
)

/** What the volume keys do on a camera screen (SWIRL-435). Never start or stop: a press in a pocket could end the stream. */
enum class VolumeKeyAction(val key: String, val label: String) {
    OFF("off", "Off"),
    ZOOM("zoom", "Zoom"),
    FLIP("flip", "Flip camera"),
    ;

    companion object {
        fun fromKey(key: String?): VolumeKeyAction = entries.firstOrNull { it.key == key } ?: OFF
    }
}

interface CameraSettingsStore {
    fun load(): CameraSettings

    fun save(settings: CameraSettings)
}

/** App-private SharedPreferences (`swirl_camera`). */
class SharedPreferencesCameraSettings(context: Context) : CameraSettingsStore {
    private val prefs = context.applicationContext.getSharedPreferences(FILE_NAME, Context.MODE_PRIVATE)

    override fun load() = CameraSettings(
        startLensKey = prefs.getString(KEY_START_LENS, null),
        mirrorFrontPreview = prefs.getBoolean(KEY_MIRROR_FRONT, true),
        // Before SWIRL-435 a switch: on was zoom.
        volumeKeys = prefs.getString(KEY_VOLUME_KEYS, null)?.let(VolumeKeyAction::fromKey)
            ?: if (prefs.getBoolean(KEY_VOLUME_ZOOM, false)) VolumeKeyAction.ZOOM else VolumeKeyAction.OFF,
        keepZoomOnSwitch = prefs.getBoolean(KEY_KEEP_ZOOM, false),
        orientationLock = prefs.getBoolean(KEY_ORIENTATION_LOCK, false),
        whiteBalance = WhiteBalance.fromKey(prefs.getString(KEY_WHITE_BALANCE, null)),
        antiFlicker = AntiFlicker.fromKey(prefs.getString(KEY_ANTI_FLICKER, null)),
        processing = ProcessingSettings(
            electronicStabilization = prefs.getBoolean(KEY_EIS, true),
            opticalStabilization = prefs.getBoolean(KEY_OIS, true),
            noiseReduction = NoiseReduction.fromKey(prefs.getString(KEY_NOISE_REDUCTION, null)),
        ),
        infinityFocus = prefs.getBoolean(KEY_INFINITY_FOCUS, false),
    )

    override fun save(settings: CameraSettings) {
        prefs.edit {
            if (settings.startLensKey == null) remove(KEY_START_LENS) else putString(KEY_START_LENS, settings.startLensKey)
            putBoolean(KEY_MIRROR_FRONT, settings.mirrorFrontPreview)
            putString(KEY_VOLUME_KEYS, settings.volumeKeys.key)
            remove(KEY_VOLUME_ZOOM)
            putBoolean(KEY_KEEP_ZOOM, settings.keepZoomOnSwitch)
            putBoolean(KEY_ORIENTATION_LOCK, settings.orientationLock)
            putString(KEY_WHITE_BALANCE, settings.whiteBalance.key)
            putString(KEY_ANTI_FLICKER, settings.antiFlicker.key)
            putBoolean(KEY_EIS, settings.processing.electronicStabilization)
            putBoolean(KEY_OIS, settings.processing.opticalStabilization)
            putString(KEY_NOISE_REDUCTION, settings.processing.noiseReduction.key)
            putBoolean(KEY_INFINITY_FOCUS, settings.infinityFocus)
        }
    }

    companion object {
        /** Reset settings (SWIRL-126) clears this file. */
        const val FILE_NAME = "swirl_camera"
        private const val KEY_START_LENS = "start_lens"
        private const val KEY_MIRROR_FRONT = "mirror_front_preview"
        private const val KEY_VOLUME_ZOOM = "volume_keys_zoom"
        private const val KEY_VOLUME_KEYS = "volume_keys"
        private const val KEY_KEEP_ZOOM = "keep_zoom_on_switch"
        private const val KEY_ORIENTATION_LOCK = "orientation_lock"
        private const val KEY_WHITE_BALANCE = "white_balance"
        private const val KEY_ANTI_FLICKER = "anti_flicker"
        private const val KEY_EIS = "electronic_stabilization"
        private const val KEY_OIS = "optical_stabilization"
        private const val KEY_NOISE_REDUCTION = "noise_reduction"
        private const val KEY_INFINITY_FOCUS = "infinity_focus"
    }
}
