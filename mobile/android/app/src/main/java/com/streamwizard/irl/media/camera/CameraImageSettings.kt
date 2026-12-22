package com.streamwizard.irl.media.camera

import android.hardware.camera2.CaptureRequest

/**
 * White balance preset (SWIRL-110): the `CONTROL_AWB_MODE` it asks for. Indoor is incandescent
 * (warm tungsten light), the usual "indoor" preset.
 */
enum class WhiteBalance(val key: String, val label: String, val awbMode: Int) {
    AUTO("auto", "Auto", CaptureRequest.CONTROL_AWB_MODE_AUTO),
    DAYLIGHT("daylight", "Daylight", CaptureRequest.CONTROL_AWB_MODE_DAYLIGHT),
    CLOUDY("cloudy", "Cloudy", CaptureRequest.CONTROL_AWB_MODE_CLOUDY_DAYLIGHT),
    INDOOR("indoor", "Indoor", CaptureRequest.CONTROL_AWB_MODE_INCANDESCENT),
    ;

    companion object {
        fun fromKey(key: String?): WhiteBalance = entries.firstOrNull { it.key == key } ?: AUTO
    }
}

/** Anti-flicker (SWIRL-110): the `CONTROL_AE_ANTIBANDING_MODE` it asks for. */
enum class AntiFlicker(val key: String, val label: String, val antibandingMode: Int) {
    AUTO("auto", "Auto", CaptureRequest.CONTROL_AE_ANTIBANDING_MODE_AUTO),
    HZ_50("50hz", "50 Hz", CaptureRequest.CONTROL_AE_ANTIBANDING_MODE_50HZ),
    HZ_60("60hz", "60 Hz", CaptureRequest.CONTROL_AE_ANTIBANDING_MODE_60HZ),
    ;

    companion object {
        fun fromKey(key: String?): AntiFlicker = entries.firstOrNull { it.key == key } ?: AUTO
    }
}

/**
 * The AWB mode to request: [wb]'s when the camera lists it in [awbModes], else auto when listed,
 * else null (leave the template's mode). An empty list (not reported) also gives null.
 */
fun chooseAwbMode(wb: WhiteBalance, awbModes: Set<Int>): Int? = when {
    wb.awbMode in awbModes -> wb.awbMode
    CaptureRequest.CONTROL_AWB_MODE_AUTO in awbModes -> CaptureRequest.CONTROL_AWB_MODE_AUTO
    else -> null
}

/** The antibanding mode to request, with the same fallback as [chooseAwbMode]. */
fun chooseAntibandingMode(flicker: AntiFlicker, antibandingModes: Set<Int>): Int? = when {
    flicker.antibandingMode in antibandingModes -> flicker.antibandingMode
    CaptureRequest.CONTROL_AE_ANTIBANDING_MODE_AUTO in antibandingModes -> CaptureRequest.CONTROL_AE_ANTIBANDING_MODE_AUTO
    else -> null
}

/**
 * The anti-flicker chips for the current camera (SWIRL-339): [disabled] are the modes its
 * `aeAvailableAntibandingModes` lacks, [shown] the choice in effect (Auto when the saved one is
 * disabled, as [chooseAntibandingMode] does), [note] the short reason.
 */
data class AntiFlickerChoice(val shown: AntiFlicker, val disabled: Set<AntiFlicker>, val note: String?)

/** Auto is never disabled (it is the fallback); empty [antibandingModes] (no camera read yet) disables nothing. */
fun antiFlickerChoice(saved: AntiFlicker, antibandingModes: Set<Int>): AntiFlickerChoice {
    val disabled = if (antibandingModes.isEmpty()) {
        emptySet()
    } else {
        AntiFlicker.entries.filter { it != AntiFlicker.AUTO && it.antibandingMode !in antibandingModes }.toSet()
    }
    // Without Auto in the list the request leaves the template's mode ([chooseAntibandingMode]).
    val fallback = if (AntiFlicker.AUTO.antibandingMode in antibandingModes) "Auto" else "the camera default"
    val note = when {
        saved in disabled -> "${saved.label} is not on this camera: using $fallback"
        disabled.isNotEmpty() -> "${disabled.joinToString(" and ") { it.label }}: not on this camera"
        else -> null
    }
    return AntiFlickerChoice(if (saved in disabled) AntiFlicker.AUTO else saved, disabled, note)
}

/** White balance and anti-flicker into a request for [plan]'s camera; a new repeating request applies a change. */
internal fun CaptureRequest.Builder.applyImage(wb: WhiteBalance, flicker: AntiFlicker, plan: CameraPlan) {
    chooseAwbMode(wb, plan.awbModes)?.let { set(CaptureRequest.CONTROL_AWB_MODE, it) }
    chooseAntibandingMode(flicker, plan.antibandingModes)?.let { set(CaptureRequest.CONTROL_AE_ANTIBANDING_MODE, it) }
}
