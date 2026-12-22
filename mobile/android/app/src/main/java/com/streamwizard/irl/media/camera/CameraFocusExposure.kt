package com.streamwizard.irl.media.camera

import android.view.Surface
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/** What a camera offers for tap to focus/meter and exposure compensation (SWIRL-109). */
data class FocusExposureSupport(
    /** `CONTROL_MAX_REGIONS_AF` / `CONTROL_MAX_REGIONS_AE`. */
    val maxAfRegions: Int = 0,
    val maxAeRegions: Int = 0,
    /** `CONTROL_AE_COMPENSATION_RANGE`, in steps of [evStep] EV (`CONTROL_AE_COMPENSATION_STEP`). */
    val evRange: IntRange = 0..0,
    val evStep: Float = 0f,
    /** `CONTROL_AE_LOCK_AVAILABLE`. */
    val aeLockAvailable: Boolean = false,
    /** `CONTROL_AF_MODE_AUTO` offered: a focus scan at a point that then holds (none on a fixed-focus camera). */
    val afAuto: Boolean = false,
    /** The lens can hold a set focus distance (SWIRL-436, [manualFocusSupported]): infinity focus works. */
    val manualFocus: Boolean = false,
) {
    val canEv: Boolean get() = evRange.first < evRange.last && evStep > 0f

    /** A tap does something: it focuses or meters at the point. */
    val canTap: Boolean get() = maxAeRegions > 0 || (afAuto && maxAfRegions > 0)

    /** AF can scan at a point: AF `AUTO` and at least one AF region. */
    val afPoint: Boolean get() = afAuto && maxAfRegions > 0

    fun clampEv(index: Int): Int = index.coerceIn(evRange)

    companion object {
        val NONE = FocusExposureSupport()
    }
}

enum class FocusMode {
    /** Continuous video AF and AE over the whole picture. */
    AUTO,

    /** Focus and meter at a point; exposure keeps adapting there. */
    POINT,

    /** As [POINT], then focus and exposure held while the scene changes. */
    LOCKED,
}

/**
 * Focus and exposure (SWIRL-109). [x], [y] (0..1) are the point: in the preview view in
 * [CameraUiState], in the camera's output frame (sensor orientation) once mapped ([sensorPoint]).
 * [evIndex] is the compensation in steps of [FocusExposureSupport.evStep], in every mode.
 */
data class FocusExposure(val mode: FocusMode = FocusMode.AUTO, val x: Float = 0.5f, val y: Float = 0.5f, val evIndex: Int = 0) {
    val isDefault: Boolean get() = mode == FocusMode.AUTO && evIndex == 0
}

/**
 * Manual focus (SWIRL-436): a movable lens (`LENS_INFO_MINIMUM_FOCUS_DISTANCE` > 0; 0 = fixed
 * focus) and `CONTROL_AF_MODE_OFF` in `CONTROL_AF_AVAILABLE_MODES`.
 */
fun manualFocusSupported(minFocusDistance: Float?, afModes: Set<Int>): Boolean =
    (minFocusDistance ?: 0f) > 0f && AF_MODE_OFF in afModes

/** Infinity focus (SWIRL-436) holds: the saved setting is on and this lens has [FocusExposureSupport.manualFocus]. */
fun infinityFocusActive(settingOn: Boolean, support: FocusExposureSupport): Boolean = settingOn && support.manualFocus

/** `CONTROL_AF_MODE_OFF`. */
const val AF_MODE_OFF = 0

/** `CONTROL_AF_MODE_AUTO`. */
const val AF_MODE_AUTO = 1

/** `CONTROL_AF_TRIGGER_START` / `CONTROL_AF_TRIGGER_CANCEL`. */
const val AF_TRIGGER_START = 1
const val AF_TRIGGER_CANCEL = 2

/** `MeteringRectangle.METERING_WEIGHT_MAX - 1`: the tapped region counts the most. */
const val METERING_WEIGHT = 999

/** A metering region is this share of the shorter side of the picture. */
const val METERING_SIZE = 0.1f

/** "+0.7 EV", "-1.0 EV", "0 EV". */
fun formatEv(index: Int, step: Float): String {
    val tenths = (index * step * 10).roundToInt()
    if (tenths == 0) return "0 EV"
    val sign = if (tenths > 0) "+" else "-"
    return "$sign${abs(tenths) / 10}.${abs(tenths) % 10} EV"
}

/**
 * Whether the front preview is shown mirrored. [stageDrawn] (SWIRL-403): the GL stage mirrors a
 * front picture exactly per the setting, on every API. The camera's own preview
 * ([previewMirrorMode]): no API below 33, where the system mirrors a front preview.
 */
fun previewShownMirrored(sdkInt: Int, front: Boolean, mirrorWanted: Boolean, stageDrawn: Boolean): Boolean = when {
    !front -> false
    stageDrawn -> mirrorWanted
    else -> when (previewMirrorMode(sdkInt, front, mirrorWanted)) {
        MIRROR_MODE_H -> true
        null -> sdkInt < 33
        else -> false
    }
}

/**
 * A point in the preview view (0..1) to the same point in the camera's output frame (sensor
 * orientation, 0..1). The preview is upright for the user (the camera's own transform, then
 * the compositor or `previewTransform` undoes the display rotation), so it is the sensor picture
 * turned the Camera2 way, back `(sensor - display)`, front `(sensor + display)` (the same turn
 * as the stream, [com.streamwizard.irl.media.gl.streamRotationDegrees]), then flipped left-right
 * when [previewMirrored]. This undoes both. In landscape the turn is 0 or 180.
 */
fun sensorPoint(
    x: Float,
    y: Float,
    displayRotation: Int,
    sensorOrientation: Int,
    frontFacing: Boolean,
    previewMirrored: Boolean,
): Pair<Float, Float> {
    val display = when (displayRotation) {
        Surface.ROTATION_90 -> 90
        Surface.ROTATION_180 -> 180
        Surface.ROTATION_270 -> 270
        else -> 0
    }
    val turn = if (frontFacing) (sensorOrientation + display) % 360 else (sensorOrientation - display + 720) % 360
    val u = if (previewMirrored) 1f - x else x
    val v = y
    // The view shows the sensor picture turned [turn] clockwise; turn it back.
    return when (turn) {
        90 -> v to 1f - u
        180 -> 1f - u to 1f - v
        270 -> 1f - v to u
        else -> u to v
    }
}

/**
 * The metering region (active-array coordinates) around the output-frame point [x], [y]: a
 * square [METERING_SIZE] of the picture's shorter side, kept inside the shown picture. The output is
 * the centred part of the frame with the output's aspect. The frame: with [ZoomMethod.CROP] the
 * crop region; with [ZoomMethod.RATIO] the whole active array, because `CONTROL_ZOOM_RATIO`
 * (API 30+) says "the coordinate system of activeArraySize ... is used to represent
 * post-zoomRatio field of view". Null when the active array size is unknown.
 * Known limit: with video stabilization on, the output is a further crop that this ignores.
 */
fun meteringRegion(
    activeWidth: Int,
    activeHeight: Int,
    output: VideoSize,
    method: ZoomMethod,
    zoom: Float,
    x: Float,
    y: Float,
): CropRect? {
    if (activeWidth <= 0 || activeHeight <= 0 || output.width <= 0 || output.height <= 0) return null
    val frame = if (method == ZoomMethod.CROP) cropRegion(activeWidth, activeHeight, zoom) else CropRect(0, 0, activeWidth, activeHeight)
    val aspect = output.width.toFloat() / output.height
    var shownW = frame.width.toFloat()
    var shownH = frame.height.toFloat()
    if (shownW / shownH > aspect) shownW = shownH * aspect else shownH = shownW / aspect
    val shownLeft = frame.left + (frame.width - shownW) / 2
    val shownTop = frame.top + (frame.height - shownH) / 2
    val cx = shownLeft + x.coerceIn(0f, 1f) * shownW
    val cy = shownTop + y.coerceIn(0f, 1f) * shownH
    val side = (min(shownW, shownH) * METERING_SIZE).roundToInt().coerceAtLeast(1)
    val left = (cx - side / 2f).roundToInt().coerceIn(shownLeft.roundToInt(), maxOf(shownLeft.roundToInt(), (shownLeft + shownW).toInt() - side))
    val top = (cy - side / 2f).roundToInt().coerceIn(shownTop.roundToInt(), maxOf(shownTop.roundToInt(), (shownTop + shownH).toInt() - side))
    return CropRect(left, top, left + side, top + side)
}

/**
 * AF scans at the tapped point on this camera: [FocusExposureSupport.afPoint] and a known active
 * array (a region). Else AF stays continuous and a tap only meters.
 */
val CameraPlan.afPointUsable: Boolean get() = focusSupport.afPoint && activeArrayWidth > 0 && activeArrayHeight > 0

/** The log line for a focus/exposure change: mode, sensor point and region, EV. */
fun describeFocus(fe: FocusExposure, region: CropRect?, support: FocusExposureSupport, infinity: Boolean = false): String {
    val ev = "EV ${formatEv(support.clampEv(fe.evIndex), support.evStep)} (index ${fe.evIndex})" +
        if (infinity) ", focus at infinity" else ""
    if (fe.mode == FocusMode.AUTO) return "focus/exposure AUTO, $ev"
    val point = "(${(fe.x * 100).roundToInt() / 100f}, ${(fe.y * 100).roundToInt() / 100f})"
    val r = region?.let { "[${it.left},${it.top},${it.right},${it.bottom}]" } ?: "none"
    return "focus/exposure ${fe.mode} at sensor $point, region $r, $ev"
}
