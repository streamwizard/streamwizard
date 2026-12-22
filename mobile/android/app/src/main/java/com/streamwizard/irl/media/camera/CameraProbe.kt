package com.streamwizard.irl.media.camera

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.params.DynamicRangeProfiles
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * Camera capability probe (SWIRL-300): what each camera id and each physical sub-camera really
 * offers, with the phone's model and firmware build, so a firmware update that changes lens
 * access or stabilisation shows in the log instead of being guessed. [CameraInventory.read]
 * logs [cameraProbeLines] at info under [PROBE_TAG] (`adb logcat -s SwirlCameraProbe`), one
 * line per camera; the Camera test screen shows the same lines.
 */
data class CameraProbeEntry(
    val id: String,
    /** The logical camera this physical sub-camera belongs to; null for an id of `getCameraIdList`. */
    val logicalParent: String?,
    val facing: Facing,
    /** `INFO_SUPPORTED_HARDWARE_LEVEL`; null when not reported. */
    val hardwareLevel: Int?,
    /** `CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES`. */
    val fpsRanges: List<FpsRange>,
    /** `CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES`. */
    val videoStabilizationModes: List<Int>,
    /** `LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION`. */
    val opticalStabilizationModes: List<Int>,
    /** `REQUEST_AVAILABLE_DYNAMIC_RANGE_PROFILES` (API 33+); null below that or when not reported. */
    val dynamicRangeProfiles: List<Long>?,
    /** `CONTROL_ZOOM_RATIO_RANGE` (API 30+). */
    val zoomRatioRange: ZoomRange?,
    /** `SCALER_AVAILABLE_STREAM_USE_CASES` (API 33+); null below that or when not reported. */
    val streamUseCases: List<Long>?,
    /** `SENSOR_INFO_TIMESTAMP_SOURCE`: REALTIME means one clock with the other cameras (SWIRL-347). */
    val timestampSource: Int? = null,
    /**
     * The largest PRIVATE/YUV size of `SCALER_MANDATORY_CONCURRENT_STREAM_COMBINATIONS` (API 30+):
     * what this camera is guaranteed while another one runs (SWIRL-347); null when it is in no pair.
     */
    val concurrentSize: VideoSize? = null,
)

/**
 * Whether an app may run two cameras at once (SWIRL-347): `FEATURE_CAMERA_CONCURRENT`, the camera
 * id sets of `getConcurrentCameraIds` (API 30+, null below), and the media performance class
 * (33 and up must offer front + back together; 0 when not declared).
 */
data class ConcurrentCameras(val feature: Boolean, val pairs: List<List<String>>?, val mediaPerformanceClass: Int) {
    companion object {
        @SuppressLint("InlinedApi")
        fun read(context: Context, manager: CameraManager): ConcurrentCameras {
            return ConcurrentCameras(
                feature = context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_CONCURRENT),
                pairs = if (Build.VERSION.SDK_INT >= 30) {
                    runCatching { manager.concurrentCameraIds.map { it.sorted() }.sortedBy { it.joinToString("+") } }.getOrNull()
                } else {
                    null
                },
                mediaPerformanceClass = if (Build.VERSION.SDK_INT >= 31) Build.VERSION.MEDIA_PERFORMANCE_CLASS else 0,
            )
        }
    }
}

/** The phone and its firmware build (`android.os.Build`), for the first probe line. */
data class DeviceBuild(
    val manufacturer: String,
    val model: String,
    val device: String,
    val release: String,
    val sdk: Int,
    /** `Build.DISPLAY`: the firmware build id. */
    val display: String,
    /** `Build.VERSION.INCREMENTAL`: on Samsung the firmware version (e.g. G996BXXS…). */
    val incremental: String,
    val securityPatch: String,
) {
    companion object {
        fun current() = DeviceBuild(
            Build.MANUFACTURER.orEmpty(), Build.MODEL.orEmpty(), Build.DEVICE.orEmpty(), Build.VERSION.RELEASE.orEmpty(),
            Build.VERSION.SDK_INT, Build.DISPLAY.orEmpty(), Build.VERSION.INCREMENTAL.orEmpty(), Build.VERSION.SECURITY_PATCH.orEmpty(),
        )
    }
}

const val PROBE_TAG = "SwirlCameraProbe"

/**
 * The probe as log lines: the device first, then whether two cameras may run at once (when
 * [concurrent] is given), then one line per camera id and physical sub-camera.
 */
fun cameraProbeLines(build: DeviceBuild, entries: List<CameraProbeEntry>, concurrent: ConcurrentCameras? = null): List<String> =
    listOfNotNull(
        "device ${build.manufacturer} ${build.model} (${build.device}), Android ${build.release} (API ${build.sdk}), " +
            "build ${build.display}, incremental ${build.incremental}, security patch ${build.securityPatch}",
        concurrent?.let(::concurrentLine),
    ) + entries.map(::probeLine)

private fun concurrentLine(c: ConcurrentCameras) = buildString {
    append("concurrent cameras: feature ").append(if (c.feature) "yes" else "no")
    append(", pairs ").append(c.pairs?.let { p -> if (p.isEmpty()) "none" else p.joinToString(" ") { it.joinToString("+") } } ?: "n/a")
    append(", media performance class ").append(if (c.mediaPerformanceClass > 0) c.mediaPerformanceClass else "none")
}

/**
 * Per lens, whether 60 fps is offered there (SWIRL-302: its camera id advertises a fixed [60,60]
 * range, [CameraCapabilities.hasFixed60Fps]); a lens of a logical camera uses that camera's ranges.
 */
fun lensFpsLines(lenses: List<LensOption>, caps: (String) -> CameraCapabilities?): List<String> =
    lenses.map { "lens $it: 60 fps ${if (caps(it.cameraId)?.hasFixed60Fps == true) "yes" else "no"}" }

private fun probeLine(e: CameraProbeEntry) = buildString {
    append(if (e.logicalParent == null) "camera " else "physical ").append(e.id).append(' ').append(e.facing.key)
    e.logicalParent?.let { append(" (in ").append(it).append(')') }
    append(": level ").append(e.hardwareLevel?.let { ProbeNames.hardwareLevel[it] ?: "?$it" } ?: "n/a")
    append(", fps ").append(e.fpsRanges.ifEmpty { null }?.joinToString(" ") ?: "n/a")
    append(", video stab ").append(names(e.videoStabilizationModes, ProbeNames.videoStabilization))
    append(", ois ").append(names(e.opticalStabilizationModes, ProbeNames.opticalStabilization))
    append(", dynamic range ").append(e.dynamicRangeProfiles?.let { names(it, ProbeNames.dynamicRange) } ?: "n/a")
    append(", zoom ").append(e.zoomRatioRange ?: "n/a")
    append(", use cases ").append(e.streamUseCases?.let { names(it, ProbeNames.streamUseCase) } ?: "n/a")
    append(", timestamp ").append(e.timestampSource?.let { ProbeNames.timestampSource[it] ?: "?$it" } ?: "n/a")
    append(", concurrent size ").append(e.concurrentSize?.let { "${it.width}x${it.height}" } ?: "n/a")
}

private fun <T> names(values: List<T>, table: Map<T, String>) =
    if (values.isEmpty()) "none" else values.joinToString(" ") { table[it] ?: "?$it" }

/** The constant names the probe prints (values from the Camera2 API, inlined at compile time). */
@SuppressLint("InlinedApi")
internal object ProbeNames {
    val hardwareLevel = mapOf(
        CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED to "LIMITED",
        CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_FULL to "FULL",
        CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LEGACY to "LEGACY",
        CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_3 to "LEVEL_3",
        CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_EXTERNAL to "EXTERNAL",
    )
    val videoStabilization = mapOf(
        CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF to "OFF",
        CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_ON to "ON",
        CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION to "PREVIEW",
    )
    val opticalStabilization = mapOf(
        CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF to "OFF",
        CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_ON to "ON",
    )
    val dynamicRange = mapOf(
        DynamicRangeProfiles.STANDARD to "STANDARD",
        DynamicRangeProfiles.HLG10 to "HLG10",
        DynamicRangeProfiles.HDR10 to "HDR10",
        DynamicRangeProfiles.HDR10_PLUS to "HDR10_PLUS",
        DynamicRangeProfiles.DOLBY_VISION_10B_HDR_REF to "DV_10B_REF",
        DynamicRangeProfiles.DOLBY_VISION_10B_HDR_REF_PO to "DV_10B_REF_PO",
        DynamicRangeProfiles.DOLBY_VISION_10B_HDR_OEM to "DV_10B_OEM",
        DynamicRangeProfiles.DOLBY_VISION_10B_HDR_OEM_PO to "DV_10B_OEM_PO",
        DynamicRangeProfiles.DOLBY_VISION_8B_HDR_REF to "DV_8B_REF",
        DynamicRangeProfiles.DOLBY_VISION_8B_HDR_REF_PO to "DV_8B_REF_PO",
        DynamicRangeProfiles.DOLBY_VISION_8B_HDR_OEM to "DV_8B_OEM",
        DynamicRangeProfiles.DOLBY_VISION_8B_HDR_OEM_PO to "DV_8B_OEM_PO",
    )
    val streamUseCase = mapOf(
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_DEFAULT.toLong() to "DEFAULT",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_PREVIEW.toLong() to "PREVIEW",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_STILL_CAPTURE.toLong() to "STILL_CAPTURE",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_VIDEO_RECORD.toLong() to "VIDEO_RECORD",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_PREVIEW_VIDEO_STILL.toLong() to "PREVIEW_VIDEO_STILL",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_VIDEO_CALL.toLong() to "VIDEO_CALL",
        CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_CROPPED_RAW.toLong() to "CROPPED_RAW",
    )
    val timestampSource = mapOf(
        CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN to "UNKNOWN",
        CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME to "REALTIME",
    )
}

/** Reads the probe's keys of one camera; a key the phone does not report (or its API level lacks) is null or empty. */
internal fun probeEntry(id: String, chars: CameraCharacteristics, logicalParent: String?, facing: Facing): CameraProbeEntry {
    return CameraProbeEntry(
        id = id,
        logicalParent = logicalParent,
        facing = facing,
        hardwareLevel = chars.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL),
        fpsRanges = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES).orEmpty().map { FpsRange(it.lower, it.upper) },
        videoStabilizationModes = chars.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)?.toList().orEmpty(),
        opticalStabilizationModes = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)?.toList().orEmpty(),
        dynamicRangeProfiles = if (Build.VERSION.SDK_INT >= 33) {
            chars.get(CameraCharacteristics.REQUEST_AVAILABLE_DYNAMIC_RANGE_PROFILES)?.supportedProfiles?.sorted()
        } else {
            null
        },
        zoomRatioRange = if (Build.VERSION.SDK_INT >= 30) chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)?.let { ZoomRange(it.lower, it.upper) } else null,
        streamUseCases = if (Build.VERSION.SDK_INT >= 33) chars.get(CameraCharacteristics.SCALER_AVAILABLE_STREAM_USE_CASES)?.toList() else null,
        timestampSource = chars.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE),
        // Built by the framework, can throw on some HALs: lose this field only, not the line.
        concurrentSize = if (Build.VERSION.SDK_INT >= 30) runCatching { concurrentSize(chars) }.getOrNull() else null,
    )
}

@RequiresApi(30)
private fun concurrentSize(chars: CameraCharacteristics): VideoSize? =
    chars.get(CameraCharacteristics.SCALER_MANDATORY_CONCURRENT_STREAM_COMBINATIONS).orEmpty()
        .flatMap { it.streamsInformation }
        .filter { it.format == ImageFormat.PRIVATE || it.format == ImageFormat.YUV_420_888 }
        .flatMap { it.availableSizes }
        .maxByOrNull { it.width.toLong() * it.height }
        ?.let { VideoSize(it.width, it.height) }
