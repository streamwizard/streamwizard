package com.streamwizard.irl.media.camera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.MediaCodec
import android.os.Build
import android.util.Log
import android.view.SurfaceHolder
import com.streamwizard.irl.media.SensorTimestampSource

/**
 * The phone's cameras as Camera2 reports them (SWIRL-107): every id in `getCameraIdList`, the
 * physical sub-cameras of logical multi-cameras, and the [lenses] offered from them
 * ([buildLenses]). Read once per pipeline; logged at info so a phone's real shape can be checked.
 * [probe]: the capability probe's lines (SWIRL-300, [cameraProbeLines]), also logged by [read].
 */
class CameraInventory(
    val cameras: List<CameraDescription>,
    val physical: Map<String, CameraDescription>,
    val probe: List<String> = emptyList(),
) {
    val lenses: List<LensOption> = buildLenses(cameras, physical)

    fun capabilities(cameraId: String): CameraCapabilities? = cameras.firstOrNull { it.id == cameraId }?.caps

    /**
     * The ids whose "available" report (`CameraManager.AvailabilityCallback`, SWIRL-168) can mean
     * that [cameraId] is free again: the id itself, and every logical camera that has it as a
     * physical sub-camera (a lens exposed both as its own id and inside the logical back camera
     * is busy while another app holds the logical one).
     */
    fun availabilityIds(cameraId: String): Set<String> =
        setOf(cameraId) + cameras.filter { cameraId in it.physicalIds }.map { it.id }

    companion object {
        private const val TAG = "SwirlCamera"

        /** [probeOf]: reads one camera's probe ([probeEntry]); its failure costs only that probe line, never the camera. */
        fun read(
            context: Context,
            probeOf: (String, CameraCharacteristics, String?, Facing) -> CameraProbeEntry = ::probeEntry,
        ): CameraInventory {
            val manager = context.getSystemService(CameraManager::class.java) ?: return CameraInventory(emptyList(), emptyMap())
            val ids = runCatching { manager.cameraIdList.toList() }.getOrDefault(emptyList())
            val entries = mutableListOf<CameraProbeEntry>()
            fun probe(id: String, chars: CameraCharacteristics, parent: String?, facing: Facing) {
                runCatching { probeOf(id, chars, parent, facing) }
                    .onFailure { Log.w(PROBE_TAG, "camera $id: probe unreadable (${it.javaClass.simpleName})") }
                    .getOrNull()?.let(entries::add)
            }
            val cameras = ids.mapNotNull { id ->
                runCatching {
                    val chars = manager.getCameraCharacteristics(id)
                    describe(id, chars, openable = true).also { probe(id, chars, null, it.facing) }
                }
                    .onFailure { Log.w(TAG, "camera $id: characteristics unreadable (${it.javaClass.simpleName})") }
                    .getOrNull()
            }
            val physical = buildMap {
                for (pid in cameras.flatMap { it.physicalIds }.distinct()) {
                    val parent = cameras.first { pid in it.physicalIds }.id
                    runCatching {
                        val chars = manager.getCameraCharacteristics(pid)
                        describe(pid, chars, openable = false).also { probe(pid, chars, parent, it.facing) }
                    }.getOrNull()?.let { put(pid, it) }
                }
            }
            val lensLines = lensFpsLines(buildLenses(cameras, physical)) { id -> cameras.firstOrNull { it.id == id }?.caps }
            val probeLines = cameraProbeLines(DeviceBuild.current(), entries, ConcurrentCameras.read(context, manager)) + lensLines
            val inventory = CameraInventory(cameras, physical, probeLines)
            cameras.forEach { Log.i(TAG, "camera ${summary(it)}") }
            physical.values.forEach { Log.i(TAG, "physical camera ${summary(it)}") }
            Log.i(TAG, "lenses: ${inventory.lenses.joinToString()}")
            probeLines.forEach { Log.i(PROBE_TAG, it) }
            last = inventory
            return inventory
        }

        /** The last [read], null before the first. */
        @Volatile var last: CameraInventory? = null
            private set

        /**
         * The last [read], else a fresh one: settings opened from the live view showed the lens list
         * late while it read every camera again next to the running one (SWIRL-398).
         * shortcut: the camera list is taken as fixed while the app runs; a USB camera plugged in later needs a camera restart to show.
         */
        fun cached(context: Context): CameraInventory = last ?: read(context)

        private fun summary(c: CameraDescription) = buildString {
            append(c.id).append(' ').append(c.facing.key)
            if (!c.backwardCompatible) append(" (not backward compatible)")
            append(", focal ").append(c.focalLengthsMm).append(" mm")
            append(", sensor ").append(c.sensorWidthMm).append('x').append(c.sensorHeightMm).append(" mm")
            c.equivalentFocalMm?.let { append(", ~").append(it.toInt()).append(" mm equiv") }
            if (c.physicalIds.isNotEmpty()) append(", physical ").append(c.physicalIds)
            c.caps?.let { caps ->
                append(", zoom ratio ").append(caps.zoomRatioRange ?: "n/a")
                append(", max digital zoom ").append(caps.maxDigitalZoom)
                if (caps.hasFlash) append(", flash")
                caps.focusSupport.let { f ->
                    append(", regions af ").append(f.maxAfRegions).append(" ae ").append(f.maxAeRegions)
                    append(", ev ").append(f.evRange).append(" x ").append(f.evStep).append(", ae lock ").append(f.aeLockAvailable)
                }
                append(", ").append(caps.outputSizes.size).append(" video sizes")
                append(if (TARGET_SIZE in caps.outputSizes) " incl. $TARGET_SIZE" else " without $TARGET_SIZE")
                append(", fps ").append(caps.fpsRanges)
                append(", ").append(caps.processingModes)
            }
        }

        private fun describe(id: String, chars: CameraCharacteristics, openable: Boolean): CameraDescription {
            val facing = when (chars.get(CameraCharacteristics.LENS_FACING)) {
                CameraCharacteristics.LENS_FACING_FRONT -> Facing.FRONT
                CameraCharacteristics.LENS_FACING_EXTERNAL -> Facing.EXTERNAL
                else -> Facing.BACK
            }
            val capabilities = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES)?.toSet().orEmpty()
            val logical = Build.VERSION.SDK_INT >= 28 &&
                CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA in capabilities
            val physicalIds = if (logical && Build.VERSION.SDK_INT >= 28) chars.physicalCameraIds.toList() else emptyList()
            val sensor = chars.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE)
            // SWIRL-112: shows whether EIS, OIS and NR are session keys on this phone (null: none listed).
            if (openable && Build.VERSION.SDK_INT >= 28) Log.i(TAG, "camera $id session keys: ${chars.availableSessionKeys?.joinToString { it.name } ?: "none"}")
            return CameraDescription(
                id = id,
                facing = facing,
                backwardCompatible = CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE in capabilities,
                focalLengthsMm = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.toList().orEmpty(),
                sensorWidthMm = sensor?.width,
                sensorHeightMm = sensor?.height,
                physicalIds = physicalIds,
                caps = if (openable) capabilities(id, chars, facing) else null,
            )
        }

        private fun capabilities(id: String, chars: CameraCharacteristics, facing: Facing): CameraCapabilities? {
            val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: return null
            val forEncoder = map.getOutputSizes(MediaCodec::class.java).orEmpty().map { VideoSize(it.width, it.height) }
            val forPreview = map.getOutputSizes(SurfaceHolder::class.java).orEmpty().map { VideoSize(it.width, it.height) }.toSet()
            val afModes = chars.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES)?.toSet().orEmpty()
            return CameraCapabilities(
                cameraId = id,
                outputSizes = forEncoder.filter { it in forPreview },
                fpsRanges = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES).orEmpty()
                    .map { FpsRange(it.lower, it.upper) },
                videoStabilizationModes = chars.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)
                    ?.toSet().orEmpty(),
                afModes = afModes,
                timestampSource = when (chars.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE)) {
                    CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME -> SensorTimestampSource.REALTIME
                    else -> SensorTimestampSource.UNKNOWN
                },
                sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0,
                facing = facing,
                zoomRatioRange = if (Build.VERSION.SDK_INT >= 30) {
                    chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)?.let { ZoomRange(it.lower, it.upper) }
                } else {
                    null
                },
                maxDigitalZoom = chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 1f,
                activeArrayWidth = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)?.width() ?: 0,
                activeArrayHeight = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)?.height() ?: 0,
                hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true,
                awbModes = chars.get(CameraCharacteristics.CONTROL_AWB_AVAILABLE_MODES)?.toSet().orEmpty(),
                antibandingModes = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_ANTIBANDING_MODES)?.toSet().orEmpty(),
                focusSupport = FocusExposureSupport(
                    maxAfRegions = chars.get(CameraCharacteristics.CONTROL_MAX_REGIONS_AF) ?: 0,
                    maxAeRegions = chars.get(CameraCharacteristics.CONTROL_MAX_REGIONS_AE) ?: 0,
                    evRange = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE)?.let { it.lower..it.upper } ?: 0..0,
                    evStep = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP)?.toFloat() ?: 0f,
                    aeLockAvailable = chars.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE) == true,
                    afAuto = CameraCharacteristics.CONTROL_AF_MODE_AUTO in afModes,
                    manualFocus = manualFocusSupported(chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE), afModes),
                ),
                opticalStabilizationModes = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)?.toSet().orEmpty(),
                noiseReductionModes = chars.get(CameraCharacteristics.NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES)?.toSet().orEmpty(),
            )
        }
    }
}
