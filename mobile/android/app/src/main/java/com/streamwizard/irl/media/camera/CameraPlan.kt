package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource
import kotlin.math.abs
import kotlin.math.ln

data class VideoSize(val width: Int, val height: Int) {
    val area get() = width.toLong() * height
    override fun toString() = "${width}x$height"
}

data class FpsRange(val lower: Int, val upper: Int) {
    override fun toString() = "[$lower,$upper]"
}

/** `CONTROL_ZOOM_RATIO_RANGE` (API 30+): the zoom ratios the camera accepts. */
data class ZoomRange(val lower: Float, val upper: Float) {
    override fun toString() = "[$lower,$upper]"
}

/** Which way a camera looks (`LENS_FACING`). */
enum class Facing(val key: String, val label: String) {
    BACK("back", "Back"),
    FRONT("front", "Front"),
    EXTERNAL("external", "External"),
    ;

    companion object {
        fun fromKey(key: String): Facing? = entries.firstOrNull { it.key == key }
    }
}

/** What the camera offers, read from `CameraCharacteristics` by [CameraInventory]. */
data class CameraCapabilities(
    val cameraId: String,
    val outputSizes: List<VideoSize>,
    val fpsRanges: List<FpsRange>,
    val videoStabilizationModes: Set<Int>,
    val afModes: Set<Int>,
    val timestampSource: SensorTimestampSource,
    val sensorOrientation: Int,
    val facing: Facing = Facing.BACK,
    /** Null below API 30 or when the camera does not report it. */
    val zoomRatioRange: ZoomRange? = null,
    /** `SCALER_AVAILABLE_MAX_DIGITAL_ZOOM`: the crop-zoom limit (SWIRL-108). */
    val maxDigitalZoom: Float = 1f,
    /** `SENSOR_INFO_ACTIVE_ARRAY_SIZE`: the frame of `SCALER_CROP_REGION`. */
    val activeArrayWidth: Int = 0,
    val activeArrayHeight: Int = 0,
    /** `FLASH_INFO_AVAILABLE`: the camera has a flash unit (torch, SWIRL-111). */
    val hasFlash: Boolean = false,
    /** `CONTROL_AWB_AVAILABLE_MODES` and `CONTROL_AE_AVAILABLE_ANTIBANDING_MODES` (SWIRL-110). */
    val awbModes: Set<Int> = emptySet(),
    val antibandingModes: Set<Int> = emptySet(),
    /** `LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION` and `NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES` (SWIRL-112). */
    val opticalStabilizationModes: Set<Int> = emptySet(),
    val noiseReductionModes: Set<Int> = emptySet(),
    /** Tap to focus/meter and exposure compensation (SWIRL-109). */
    val focusSupport: FocusExposureSupport = FocusExposureSupport.NONE,
) {
    val processingModes get() = ProcessingModes(videoStabilizationModes, opticalStabilizationModes, noiseReductionModes)

    /**
     * SWIRL-302: the camera advertises a fixed [60,60] AE range. A range that only reaches 60
     * ([15,60], [30,60]) lets AE drop the rate in low light, so it does not count as 60 fps.
     */
    val hasFixed60Fps get() = FpsRange(60, 60) in fpsRanges
}

/** How the camera will run: chosen by [planCapture]. */
data class CameraPlan(
    val cameraId: String,
    val size: VideoSize,
    val fpsRange: FpsRange?,
    val continuousVideoAf: Boolean,
    val timestampSource: SensorTimestampSource,
    val sensorOrientation: Int,
    val facing: Facing = Facing.BACK,
    val zoomRatioRange: ZoomRange? = null,
    val maxDigitalZoom: Float = 1f,
    val activeArrayWidth: Int = 0,
    val activeArrayHeight: Int = 0,
    val hasFlash: Boolean = false,
    val awbModes: Set<Int> = emptySet(),
    val antibandingModes: Set<Int> = emptySet(),
    val focusSupport: FocusExposureSupport = FocusExposureSupport.NONE,
    /** EIS/OIS/NR modes the camera lists; the request step picks from them ([applyProcessing], SWIRL-112). */
    val processing: ProcessingModes = ProcessingModes(),
)

/**
 * The frame rate an encoder for this plan is set up with: the stream's [streamFps], or the
 * camera's AE range top when that is lower (a lens without the stream's rate, SWIRL-107).
 */
fun CameraPlan.encoderFps(streamFps: Int): Int = minOf(streamFps, fpsRange?.upper ?: streamFps)

/** `CONTROL_VIDEO_STABILIZATION_MODE_ON`. */
const val VIDEO_STABILIZATION_ON = 1

/** `CONTROL_AF_MODE_CONTINUOUS_VIDEO`. */
const val AF_CONTINUOUS_VIDEO = 3

val TARGET_SIZE = VideoSize(1920, 1080)

/**
 * Capture size: exactly [target] if offered; else the largest 16:9 size that fits in it (e.g.
 * 1280x720 on the emulator); else the largest size that fits; else the smallest size.
 */
fun chooseCaptureSize(sizes: List<VideoSize>, target: VideoSize = TARGET_SIZE): VideoSize? {
    if (sizes.isEmpty()) return null
    if (target in sizes) return target
    val fits = sizes.filter { it.width <= target.width && it.height <= target.height }
    val sixteenByNine = fits.filter { it.width * 9 == it.height * 16 }
    return sixteenByNine.maxByOrNull { it.area } ?: fits.maxByOrNull { it.area } ?: sizes.minByOrNull { it.area }
}

/**
 * AE target fps range: fixed [fps, fps] when offered; else the range ending at [fps] with the
 * highest lower bound (keeps exposure from dropping the rate too far); else the nearest mode
 * (SWIRL-107: a camera without a 30 fps range, e.g. after a switch): a range that contains [fps]
 * with the upper bound closest to it, else the range whose upper bound is closest to [fps] by
 * ratio (a tie goes to the faster one), each with the highest lower bound. Null only without
 * ranges (camera default).
 */
fun chooseFpsRange(ranges: List<FpsRange>, fps: Int = 30): FpsRange? {
    ranges.firstOrNull { it.lower == fps && it.upper == fps }?.let { return it }
    ranges.filter { it.upper == fps }.maxByOrNull { it.lower }?.let { return it }
    val containing = ranges.filter { it.lower <= fps && it.upper >= fps }
    if (containing.isNotEmpty()) {
        return containing.sortedWith(compareBy<FpsRange> { it.upper }.thenByDescending { it.lower }).first()
    }
    fun distance(r: FpsRange) = abs(ln(r.upper.coerceAtLeast(1).toDouble() / fps))
    return ranges.sortedWith(
        compareBy<FpsRange> { distance(it) }.thenByDescending { it.upper }.thenByDescending { it.lower },
    ).firstOrNull()
}

/**
 * The plan for [caps] at the size closest to [target] ([chooseCaptureSize]) and [fps]. A camera
 * switch while streaming passes the running encoder's size as [target], so the new camera's new
 * encoder keeps the stream's size whenever the camera offers it.
 */
fun planCapture(caps: CameraCapabilities, fps: Int = 30, target: VideoSize = TARGET_SIZE): CameraPlan? {
    val size = chooseCaptureSize(caps.outputSizes, target) ?: return null
    return CameraPlan(
        cameraId = caps.cameraId,
        size = size,
        fpsRange = chooseFpsRange(caps.fpsRanges, fps),
        continuousVideoAf = AF_CONTINUOUS_VIDEO in caps.afModes,
        timestampSource = caps.timestampSource,
        sensorOrientation = caps.sensorOrientation,
        facing = caps.facing,
        zoomRatioRange = caps.zoomRatioRange,
        maxDigitalZoom = caps.maxDigitalZoom,
        activeArrayWidth = caps.activeArrayWidth,
        activeArrayHeight = caps.activeArrayHeight,
        hasFlash = caps.hasFlash,
        awbModes = caps.awbModes,
        antibandingModes = caps.antibandingModes,
        focusSupport = caps.focusSupport,
        processing = caps.processingModes,
    )
}
