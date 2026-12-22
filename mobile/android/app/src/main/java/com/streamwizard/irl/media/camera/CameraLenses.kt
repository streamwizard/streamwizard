package com.streamwizard.irl.media.camera

import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** Lens class by field of view relative to the facing's main camera (SWIRL-107). */
enum class LensKind(val key: String, val label: String) {
    ULTRA_WIDE("ultrawide", "Ultra-wide"),
    WIDE("wide", "Wide"),
    TELE("tele", "Tele"),
    ;

    companion object {
        fun fromKey(key: String): LensKind? = entries.firstOrNull { it.key == key }

        /** Below 0.85x ultra-wide, above 1.4x tele, else wide (a second main, macro, depth). */
        fun of(factor: Float): LensKind = when {
            factor < ULTRA_WIDE_BELOW -> ULTRA_WIDE
            factor > TELE_ABOVE -> TELE
            else -> WIDE
        }

        const val ULTRA_WIDE_BELOW = 0.85f
        const val TELE_ABOVE = 1.4f
    }
}

/**
 * One camera id or physical sub-camera as `CameraCharacteristics` report it, as plain data so the
 * lens logic runs on the JVM ([CameraInventory] reads it on the phone).
 */
data class CameraDescription(
    val id: String,
    val facing: Facing,
    /** `REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE`: a normal colour camera (not depth only). */
    val backwardCompatible: Boolean = true,
    /** `LENS_INFO_AVAILABLE_FOCAL_LENGTHS`; the first is taken as the default. */
    val focalLengthsMm: List<Float> = emptyList(),
    /** `SENSOR_INFO_PHYSICAL_SIZE`. */
    val sensorWidthMm: Float? = null,
    val sensorHeightMm: Float? = null,
    /** `getPhysicalCameraIds()` of a logical multi-camera (API 28+); empty otherwise. */
    val physicalIds: List<String> = emptyList(),
    /** What a camera that can be opened offers; null for a physical sub-camera. */
    val caps: CameraCapabilities? = null,
) {
    /** 35 mm equivalent of the default focal length; null when focal length or sensor size is missing. */
    val equivalentFocalMm: Float?
        get() {
            val f = focalLengthsMm.firstOrNull() ?: return null
            val w = sensorWidthMm ?: return null
            val h = sensorHeightMm ?: return null
            val diagonal = sqrt(w * w + h * h)
            if (f <= 0f || diagonal <= 0f) return null
            return f * FULL_FRAME_DIAGONAL_MM / diagonal
        }

    companion object {
        /** Diagonal of a 36 x 24 mm frame. */
        const val FULL_FRAME_DIAGONAL_MM = 43.27f
    }
}

/**
 * A lens the streamer can pick: a camera id, and on a logical multi-camera the
 * `CONTROL_ZOOM_RATIO` that makes the phone use that physical lens (the phone changes lens by
 * itself at that ratio, so no camera reopen is needed).
 */
data class LensOption(
    val cameraId: String,
    val facing: Facing,
    val kind: LensKind,
    /** Field of view relative to the facing's main camera: 0.6, 1, 3, 5, ... */
    val factor: Float,
    /** `CONTROL_ZOOM_RATIO` to set on [cameraId]: 1 for a camera of its own. */
    val zoomRatio: Float = 1f,
    /** The facing's main camera (the first id of that facing in `getCameraIdList`). */
    val isMain: Boolean = false,
) {
    /** Stable across app starts (saved as the start camera): facing, kind and factor, not the id. */
    val key: String get() = "${facing.key}/${kind.key}/${formatFactor(factor)}"

    val label: String get() = "${formatFactor(factor)}x"

    override fun toString() = "${facing.label} $label (camera $cameraId, zoom ratio $zoomRatio)"
}

/** 0.6 -> "0.6", 1.0 -> "1", 3.0 -> "3", 2.84 -> "2.8". */
fun formatFactor(factor: Float): String {
    val tenths = (factor * 10).roundToInt()
    return if (tenths % 10 == 0) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
}

/**
 * A tele factor snapped to the nominal one (2.84 -> 3, 4.8 -> 5) when within 12 %: phones switch
 * to their tele lens at the nominal ratio, so 2.84 would stay on the main lens with digital zoom.
 */
fun snapTeleFactor(factor: Float): Float {
    val nominal = factor.roundToInt().coerceAtLeast(1)
    return if (abs(factor - nominal) <= TELE_SNAP * nominal) nominal.toFloat() else (factor * 10).roundToInt() / 10f
}

private const val TELE_SNAP = 0.12f

/** Two lenses of one kind closer than this (15 %) are the same lens. */
private val SAME_LENS = ln(1.15)

/**
 * The lenses to offer, per facing (back, front, external) in factor order (SWIRL-107), from what
 * Camera2 reports:
 *
 * - The facing's **main** camera is the first id of that facing in [cameras] (the Camera2
 *   convention for the default camera), at factor 1.
 * - On a **logical multi-camera** with `CONTROL_ZOOM_RATIO_RANGE`, its physical sub-cameras
 *   ([physical]) become lenses on the same id through the zoom ratio: an ultra-wide at the
 *   range's lower bound (when it is below 1), a tele at its snapped factor (when within the
 *   range). No reopen: the phone changes lens itself.
 * - Other ids of the facing (phones that expose each lens as its own camera) become lenses that
 *   reopen the camera, unless a lens of that kind and factor is already offered (the same lens
 *   reachable by zoom) or they are another wide one (macro, second main, depth).
 *
 * Only backward-compatible cameras with video sizes count. Without focal length or sensor size
 * only the main camera of each facing is offered. A phone with one camera gets one lens.
 */
fun buildLenses(cameras: List<CameraDescription>, physical: Map<String, CameraDescription> = emptyMap()): List<LensOption> {
    val out = mutableListOf<LensOption>()
    for (facing in Facing.entries) {
        val usable = cameras.filter { it.facing == facing && it.backwardCompatible && it.caps?.outputSizes?.isNotEmpty() == true }
        val main = usable.firstOrNull() ?: continue
        val lenses = mutableListOf(LensOption(main.id, facing, LensKind.WIDE, 1f, 1f, isMain = true))
        val reference = main.equivalentFocalMm
        val range = main.caps?.zoomRatioRange
        if (reference != null && range != null) {
            for (pid in main.physicalIds) {
                val factor = (physical[pid]?.equivalentFocalMm ?: continue) / reference
                when (LensKind.of(factor)) {
                    LensKind.ULTRA_WIDE ->
                        if (range.lower < 1f) addIfNew(lenses, LensOption(main.id, facing, LensKind.ULTRA_WIDE, range.lower, range.lower))
                    LensKind.TELE -> {
                        val ratio = snapTeleFactor(factor)
                        if (ratio <= range.upper) addIfNew(lenses, LensOption(main.id, facing, LensKind.TELE, ratio, ratio))
                    }
                    LensKind.WIDE -> Unit
                }
            }
        }
        if (reference != null) {
            for (cam in usable.drop(1)) {
                val factor = (cam.equivalentFocalMm ?: continue) / reference
                when (val kind = LensKind.of(factor)) {
                    LensKind.WIDE -> Unit
                    LensKind.ULTRA_WIDE -> addIfNew(lenses, LensOption(cam.id, facing, kind, (factor * 10).roundToInt() / 10f))
                    LensKind.TELE -> addIfNew(lenses, LensOption(cam.id, facing, kind, snapTeleFactor(factor)))
                }
            }
        }
        out += lenses.sortedBy { it.factor }
    }
    return out
}

private fun addIfNew(lenses: MutableList<LensOption>, lens: LensOption) {
    val duplicate = lenses.any {
        it.kind == lens.kind && (lens.kind == LensKind.ULTRA_WIDE || abs(ln(it.factor / lens.factor)) < SAME_LENS)
    }
    if (!duplicate) lenses += lens
}

/** The back main camera, else the first facing's main camera. */
fun defaultLens(lenses: List<LensOption>): LensOption? =
    lenses.firstOrNull { it.facing == Facing.BACK && it.isMain } ?: lenses.firstOrNull { it.isMain } ?: lenses.firstOrNull()

/**
 * The start camera for [savedKey] (SWIRL-107): that lens; else the same facing and kind with the
 * nearest factor (a phone update renumbered the lenses); else that facing's main camera; else
 * [defaultLens]. Null only without lenses.
 */
fun resolveStartLens(lenses: List<LensOption>, savedKey: String?): LensOption? {
    val fallback = defaultLens(lenses) ?: return null
    if (savedKey == null) return fallback
    lenses.firstOrNull { it.key == savedKey }?.let { return it }
    val parts = savedKey.split('/')
    val facing = parts.getOrNull(0)?.let(Facing::fromKey) ?: return fallback
    val sameFacing = lenses.filter { it.facing == facing }
    val kind = parts.getOrNull(1)?.let(LensKind::fromKey)
    val factor = parts.getOrNull(2)?.toFloatOrNull()?.takeIf { it > 0f }
    if (kind != null && factor != null) {
        sameFacing.filter { it.kind == kind }.minByOrNull { abs(ln(it.factor / factor)) }?.let { return it }
    }
    return sameFacing.firstOrNull { it.isMain } ?: fallback
}

/**
 * The lens a flip goes to (SWIRL-107): the next facing that has lenses (back -> front -> external
 * -> back), at the lens last used there in this run ([lastByFacing]), else its main camera. Null
 * when the phone has one facing only.
 */
fun flipTarget(lenses: List<LensOption>, current: LensOption, lastByFacing: Map<Facing, LensOption>): LensOption? {
    val facings = Facing.entries.filter { f -> lenses.any { it.facing == f } }
    if (facings.size < 2) return null
    val index = facings.indexOf(current.facing)
    val next = facings[(index + 1).mod(facings.size)]
    return lastByFacing[next]?.takeIf { it in lenses } ?: lenses.firstOrNull { it.facing == next && it.isMain }
        ?: lenses.first { it.facing == next }
}
