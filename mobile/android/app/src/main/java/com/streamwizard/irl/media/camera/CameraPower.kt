package com.streamwizard.irl.media.camera

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import com.streamwizard.irl.BuildConfig
import kotlin.math.abs
import kotlin.math.ln

/** Switch 1 (SWIRL-475): the template and the encoder output's stream use case. */
enum class PowerCaptureStyle(val key: String, val label: String) {
    /** `TEMPLATE_RECORD`, use case `VIDEO_RECORD`: what the app does. */
    TODAY("today", "Today"),

    /** `TEMPLATE_RECORD`, use case `VIDEO_CALL` where the camera lists it, else as today. */
    VIDEO_CALL("video_call", "Video call"),

    /** `TEMPLATE_PREVIEW`, no use case (stabilisation and session parameters as today). */
    PREVIEW("preview", "Preview"),
    ;

    companion object {
        fun fromKey(key: String?): PowerCaptureStyle = entries.firstOrNull { it.key == key } ?: TODAY
    }
}

/** SWIRL-357 spike: how PiP goes on and off in a running stream (debug builds; release always [REOPEN]). */
enum class PipTry(val key: String) {
    /** The main camera is closed and reopened (what the app does). */
    REOPEN("reopen"),

    /** Try 1: the main camera stays open; only its session is replaced (normal set-up to PiP set-up and back). */
    SESSION("session"),

    /** Tries 2 and 3: the main camera always runs in the PiP set-up; on/off only opens or closes the front camera. */
    PLAIN("plain"),
    ;

    companion object {
        fun fromKey(key: String?): PipTry = entries.firstOrNull { it.key == key } ?: REOPEN
    }
}

/**
 * Debug-only camera power test switches (SWIRL-475): which camera set-up cuts the "camera open"
 * power. The defaults are the app's normal set-up. Read at each video start ([CameraPowerSwitches]).
 */
data class CameraPower(
    val captureStyle: PowerCaptureStyle = PowerCaptureStyle.TODAY,
    /** Switch 2: AE fps before live; null = the run's rate (today). */
    val preLiveFps: Int? = null,
    /** Switch 3: before live no encoder and no encoder camera output, only the preview stage's small one. */
    val noEncoderBeforeLive: Boolean = false,
    /** Switch 4: Samsung `liveHdrMode` 0 on every request. */
    val liveHdrOff: Boolean = false,
    /** Switch 6: every output on the logical camera's main physical camera. */
    val physicalMain: Boolean = false,
    /** Switch 7: while live, the preview stage's camera output goes while no preview shows. */
    val dropHiddenPreview: Boolean = false,
    /** SWIRL-357 spike: PiP on/off without reopening the main camera. */
    val pipTry: PipTry = PipTry.REOPEN,
) {
    /** A pre-live set-up that Go Live must undo with a video restart. */
    val restartAtGoLive: Boolean get() = preLiveFps != null || noEncoderBeforeLive

    override fun toString(): String = listOfNotNull(
        "style ${captureStyle.key}".takeIf { captureStyle != PowerCaptureStyle.TODAY },
        "pre-live fps $preLiveFps".takeIf { preLiveFps != null },
        "no encoder before live".takeIf { noEncoderBeforeLive },
        "live HDR off".takeIf { liveHdrOff },
        "physical main".takeIf { physicalMain },
        "drop hidden preview".takeIf { dropHiddenPreview },
        "pip try ${pipTry.key}".takeIf { pipTry != PipTry.REOPEN },
    ).joinToString().ifEmpty { "none" }
}

/** Switch 2: the AE range for a camera that is not [encoding] yet, or null (keep the plan's). */
fun preLiveFpsRange(power: CameraPower, ranges: List<FpsRange>?, encoding: Boolean): FpsRange? {
    val fps = power.preLiveFps ?: return null
    return if (encoding || ranges.isNullOrEmpty()) null else chooseFpsRange(ranges, fps)
}

/**
 * Switch 6: of [logical]'s physical cameras the one whose angle of view is closest to the logical
 * camera's own (its default, the 1x lens), by 35 mm equivalent focal length. Null: not a logical
 * multi-camera, or sizes unknown.
 */
fun mainPhysicalId(logical: CameraDescription, physical: Map<String, CameraDescription>): String? {
    val reference = logical.equivalentFocalMm ?: return null
    return logical.physicalIds
        .mapNotNull { id -> physical[id]?.equivalentFocalMm?.let { id to abs(ln(it / reference)) } }
        .minByOrNull { it.second }?.first
}

/** Switch 6 for [cameraId] of [inventory]. */
fun mainPhysicalId(inventory: CameraInventory, cameraId: String): String? =
    inventory.cameras.firstOrNull { it.id == cameraId }?.let { mainPhysicalId(it, inventory.physical) }

/**
 * Where the switches live: shared preferences, set in Settings > Developer or by the debug build's
 * `CameraPowerReceiver` (adb). Release builds always get the defaults.
 */
object CameraPowerSwitches {
    const val FILE = "dev_camera_power"
    const val KEY_STYLE = "capture_style"
    const val KEY_PRE_LIVE_FPS = "pre_live_fps"
    const val KEY_NO_ENCODER = "no_encoder_before_live"
    const val KEY_LIVE_HDR_OFF = "live_hdr_off"
    const val KEY_PHYSICAL_MAIN = "physical_main"
    const val KEY_DROP_PREVIEW = "drop_hidden_preview"
    const val KEY_PIP_TRY = "pip_try"

    private val BOOLEAN_KEYS = setOf(KEY_NO_ENCODER, KEY_LIVE_HDR_OFF, KEY_PHYSICAL_MAIN, KEY_DROP_PREVIEW)

    fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /**
     * An adb extra ([key], [value] as sent) in the type it is stored as: style key string, fps
     * Int 0..60 (0 = same as the stream), Boolean; numbers and booleans also from strings. Null:
     * unknown key or bad value (not stored).
     */
    fun coerce(key: String, value: Any?): Any? = when (key) {
        KEY_STYLE -> value?.toString()?.takeIf { v -> PowerCaptureStyle.entries.any { it.key == v } }
        KEY_PIP_TRY -> value?.toString()?.takeIf { v -> PipTry.entries.any { it.key == v } }
        KEY_PRE_LIVE_FPS -> when (value) {
            is Int -> value
            is Long -> value.toInt()
            is String -> value.trim().toIntOrNull()
            else -> null
        }?.takeIf { it in 0..60 }
        in BOOLEAN_KEYS -> when (value) {
            is Boolean -> value
            is String -> value.trim().lowercase().toBooleanStrictOrNull()
            else -> null
        }
        else -> null
    }

    fun read(context: Context): CameraPower {
        if (!BuildConfig.DEBUG) return CameraPower()
        // Each key on its own: a value of the wrong type (an old file, a hand edit) is the default, never a crash.
        val all = prefs(context).all
        fun on(key: String) = coerce(key, all[key]) as? Boolean ?: false
        return CameraPower(
            captureStyle = PowerCaptureStyle.fromKey(coerce(KEY_STYLE, all[KEY_STYLE]) as? String),
            preLiveFps = (coerce(KEY_PRE_LIVE_FPS, all[KEY_PRE_LIVE_FPS]) as? Int)?.takeIf { it > 0 },
            noEncoderBeforeLive = on(KEY_NO_ENCODER),
            liveHdrOff = on(KEY_LIVE_HDR_OFF),
            physicalMain = on(KEY_PHYSICAL_MAIN),
            dropHiddenPreview = on(KEY_DROP_PREVIEW),
            pipTry = PipTry.fromKey(coerce(KEY_PIP_TRY, all[KEY_PIP_TRY]) as? String),
        )
    }

    fun save(context: Context, power: CameraPower) = prefs(context).edit {
        putString(KEY_STYLE, power.captureStyle.key)
        putInt(KEY_PRE_LIVE_FPS, power.preLiveFps ?: 0)
        putBoolean(KEY_NO_ENCODER, power.noEncoderBeforeLive)
        putBoolean(KEY_LIVE_HDR_OFF, power.liveHdrOff)
        putBoolean(KEY_PHYSICAL_MAIN, power.physicalMain)
        putBoolean(KEY_DROP_PREVIEW, power.dropHiddenPreview)
        putString(KEY_PIP_TRY, power.pipTry.key)
    }
}
