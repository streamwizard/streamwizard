package com.streamwizard.irl.media.camera

import android.hardware.camera2.CaptureRequest
import android.os.Build

/** `CONTROL_VIDEO_STABILIZATION_MODE_OFF`. */
const val VIDEO_STABILIZATION_OFF = 0

/** `CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION` (API 33). */
const val VIDEO_STABILIZATION_PREVIEW = 2

/** `LENS_OPTICAL_STABILIZATION_MODE_OFF` / `_ON`. */
const val OPTICAL_STABILIZATION_OFF = 0
const val OPTICAL_STABILIZATION_ON = 1

/** The streamer's noise reduction choice (SWIRL-112); [mode] is `NOISE_REDUCTION_MODE_*`, null = not set. */
enum class NoiseReduction(val key: String, val label: String, val mode: Int?) {
    DEFAULT("default", "Camera default", null),
    OFF("off", "Off", 0),
    FAST("fast", "Fast", 1),
    HIGH_QUALITY("hq", "High quality", 2),
    ;

    companion object {
        fun fromKey(key: String?): NoiseReduction = entries.firstOrNull { it.key == key } ?: DEFAULT
    }
}

/**
 * Stabilisation and noise reduction as the streamer set them (SWIRL-112, saved in
 * [CameraSettings], live in [CameraUiState.processing]). Android notes some devices want only one
 * of OIS and EIS on; both stay the streamer's choice.
 */
data class ProcessingSettings(
    val electronicStabilization: Boolean = true,
    val opticalStabilization: Boolean = true,
    val noiseReduction: NoiseReduction = NoiseReduction.DEFAULT,
)

/**
 * The modes one camera advertises (SWIRL-112): `CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES`,
 * `LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION`, `NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES`.
 */
data class ProcessingModes(
    val videoStabilization: Set<Int> = emptySet(),
    val opticalStabilization: Set<Int> = emptySet(),
    val noiseReduction: Set<Int> = emptySet(),
) {
    /** EIS modes for "on", best first: `PREVIEW_STABILIZATION` (API 33+), then `ON`. */
    fun eisModes(sdkInt: Int) =
        listOfNotNull(VIDEO_STABILIZATION_PREVIEW.takeIf { sdkInt >= 33 }, VIDEO_STABILIZATION_ON).filter { it in videoStabilization }

    /** What the screens may offer: OIS hidden without it, NR limited to the listed modes. */
    fun support(sdkInt: Int) = ProcessingSupport(
        electronicStabilization = eisModes(sdkInt).isNotEmpty(),
        opticalStabilization = OPTICAL_STABILIZATION_ON in opticalStabilization,
        noiseReduction = NoiseReduction.entries.filter { it.mode == null || it.mode in noiseReduction },
    )
}

data class ProcessingSupport(
    val electronicStabilization: Boolean = false,
    val opticalStabilization: Boolean = false,
    val noiseReduction: List<NoiseReduction> = listOf(NoiseReduction.DEFAULT),
)

/** The request values [chooseProcessing] picked; null = key not set (camera default). */
data class CameraProcessing(
    val videoStabilizationMode: Int = VIDEO_STABILIZATION_OFF,
    val opticalStabilizationMode: Int? = null,
    val noiseReductionMode: Int? = null,
) {
    override fun toString(): String {
        val eis = when (videoStabilizationMode) {
            VIDEO_STABILIZATION_PREVIEW -> "preview"
            VIDEO_STABILIZATION_ON -> "on"
            else -> "off"
        }
        val ois = when (opticalStabilizationMode) {
            null -> "n/a"
            OPTICAL_STABILIZATION_ON -> "on"
            else -> "off"
        }
        val nr = NoiseReduction.entries.firstOrNull { it.mode != null && it.mode == noiseReductionMode }?.key ?: "default"
        return "eis $eis, ois $ois, nr $nr"
    }
}

/** NR modes to try in order: a wish for noise reduction never falls back to OFF, only to the camera default. */
private fun nrOrder(nr: NoiseReduction): List<NoiseReduction> = when (nr) {
    NoiseReduction.DEFAULT -> emptyList()
    NoiseReduction.OFF -> listOf(NoiseReduction.OFF)
    NoiseReduction.FAST -> listOf(NoiseReduction.FAST, NoiseReduction.HIGH_QUALITY)
    NoiseReduction.HIGH_QUALITY -> listOf(NoiseReduction.HIGH_QUALITY, NoiseReduction.FAST)
}

/**
 * The request values for a camera's [modes] (SWIRL-112), only from what it advertises. EIS on:
 * the first of [ProcessingModes.eisModes], else off. OIS: set only when the lens lists ON. NR:
 * the wish, else the nearest listed mode ([nrOrder]), else not set.
 */
fun chooseProcessing(modes: ProcessingModes, settings: ProcessingSettings, sdkInt: Int): CameraProcessing {
    val ois = when {
        OPTICAL_STABILIZATION_ON !in modes.opticalStabilization -> null
        settings.opticalStabilization -> OPTICAL_STABILIZATION_ON
        OPTICAL_STABILIZATION_OFF in modes.opticalStabilization -> OPTICAL_STABILIZATION_OFF
        else -> null
    }
    return CameraProcessing(
        videoStabilizationMode = modes.eisModes(sdkInt).firstOrNull().takeIf { settings.electronicStabilization }
            ?: VIDEO_STABILIZATION_OFF,
        opticalStabilizationMode = ois,
        noiseReductionMode = nrOrder(settings.noiseReduction).firstOrNull { it.mode in modes.noiseReduction }?.mode,
    )
}

/**
 * The request step (SWIRL-112): the streamer's [settings] resolved against the camera's [modes].
 * A change is a new repeating request ([CameraDevicePort.imageChanged]), no session restart; the
 * EIS part of [settings] is fixed per encoder by the caller ([EisLatch]).
 */
fun applyProcessing(builder: CaptureRequest.Builder, modes: ProcessingModes, settings: ProcessingSettings) {
    val p = chooseProcessing(modes, settings, Build.VERSION.SDK_INT)
    builder.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, p.videoStabilizationMode)
    p.opticalStabilizationMode?.let { builder.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, it) }
    p.noiseReductionMode?.let { builder.set(CaptureRequest.NOISE_REDUCTION_MODE, it) }
}

/**
 * EIS fixed per encoder (SWIRL-112). `CONTROL_VIDEO_STABILIZATION_MODE` is a session key: a
 * change in a repeating request or a session rebuild can make the HAL reconfigure and hand the
 * running hardware encoder buffers of another vendor format (S24: green noise, §3 S24 notes).
 * [latch] when the encoder starts (or a camera opens without one); every request then takes OIS
 * and NR live from the settings but this EIS value ([apply]).
 */
class EisLatch {
    private var fixed: Boolean? = null

    fun latch(settings: ProcessingSettings) {
        fixed = settings.electronicStabilization
    }

    fun apply(settings: ProcessingSettings): ProcessingSettings =
        fixed?.let { settings.copy(electronicStabilization = it) } ?: settings
}
