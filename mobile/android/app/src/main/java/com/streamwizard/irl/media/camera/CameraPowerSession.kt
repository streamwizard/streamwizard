package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.os.Build
import android.util.Log
import java.util.concurrent.atomic.AtomicBoolean

// SWIRL-475: the camera power test switches on the camera thread, and the `CamPower` line that
// says at each session start what the camera really got.

private const val TAG = "CamPower"
internal const val LIVE_HDR_MODE = "samsung.android.control.liveHdrMode"
internal const val LIVE_HDR_STATE = "samsung.android.control.liveHdrState"

private val hdrWarned = AtomicBoolean(false)

/** The Samsung vendor keys, made once; null below API 29 (no public key constructors). */
private val liveHdrModeKey by lazy { if (Build.VERSION.SDK_INT >= 29) CaptureRequest.Key(LIVE_HDR_MODE, Int::class.javaPrimitiveType!!) else null }
private val liveHdrStateKey by lazy { if (Build.VERSION.SDK_INT >= 29) CaptureResult.Key(LIVE_HDR_STATE, Int::class.javaPrimitiveType!!) else null }

/** Switch 4 on a request; nothing with the default style. */
internal fun applyPowerRequest(builder: CaptureRequest.Builder, style: CaptureStyle) {
    if (!style.liveHdrOff) return
    // Not in the camera's request key list or not a Samsung: tried anyway, the failure logged once.
    val key = liveHdrModeKey
    val result = if (key != null) {
        runCatching { builder.set(key, 0) }
    } else {
        Result.failure(UnsupportedOperationException("vendor request keys need API 29"))
    }
    result.onFailure { if (!hdrWarned.getAndSet(true)) Log.w(TAG, "$LIVE_HDR_MODE = 0 not accepted: $it") }
}

/** Per camera source: what the pipeline told it for the switches, and the session start log. */
internal class CameraPowerState {
    /** The run's switches, for the log. */
    @Volatile var switches = CameraPower()

    /** Switch 3: the only output is the preview stage's input (mirrored like a stage input, not a screen). */
    @Volatile var stageInput = false

    /** Size of the preview stage's camera output, for the log. */
    @Volatile var secondSize: VideoSize? = null

    /** Camera thread: the stream use case set on the encoder output of the session being configured. */
    var useCase: Long? = null

    private var pending: String? = null
    private var trackHdr = false
    private var lastHdr: Int? = null

    /** Camera thread: a session started; [line] is logged with the first result's values. */
    fun sessionStarted(line: String, trackHdr: Boolean) {
        pending = line
        this.trackHdr = trackHdr
    }

    /** Camera thread, every completed capture: cheap unless a line waits or switch 4 is on. */
    fun onResult(result: CaptureResult) {
        val line = pending
        if (line == null && !trackHdr) return
        val key = liveHdrStateKey
        val read = if (key != null) {
            runCatching { result.get(key) }
        } else {
            Result.failure(UnsupportedOperationException("vendor result keys need API 29"))
        }
        if (read.isFailure) trackHdr = false // not a Samsung tag here: no lookup per frame
        val hdr = read.getOrNull()
        if (line != null) {
            pending = null
            lastHdr = hdr
            val physical = if (Build.VERSION.SDK_INT >= 29) result.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID) else null
            val eis = eisName(result.get(CaptureResult.CONTROL_VIDEO_STABILIZATION_MODE))
            val mode = result.get(CaptureResult.CONTROL_MODE)
            val scene = result.get(CaptureResult.CONTROL_SCENE_MODE)
            val faces = result.get(CaptureResult.STATISTICS_FACE_DETECT_MODE)
            Log.i(
                TAG,
                "$line; result: physical ${physical ?: "n/a"}, liveHdrState ${hdr ?: "n/a"}, stabilisation $eis, " +
                    "control mode ${mode ?: "n/a"}, scene mode ${scene ?: "n/a"}, face detect ${faces ?: "n/a"}",
            )
        } else if (hdr != lastHdr) {
            Log.i(TAG, "liveHdrState $lastHdr -> $hdr")
            lastHdr = hdr
        }
    }
}

private fun eisName(mode: Int?): String = when (mode) {
    null -> "n/a"
    VIDEO_STABILIZATION_OFF -> "OFF"
    VIDEO_STABILIZATION_ON -> "ON"
    VIDEO_STABILIZATION_PREVIEW -> "PREVIEW"
    else -> mode.toString()
}

/** Camera thread, a session configured: arms the `CamPower` line for its first result. */
internal fun Camera2VideoSource.armPowerLog() {
    val outputs = listOfNotNull(
        encoderSurface?.let { "stream ${plan.size}" },
        sessionPreview?.let { if (encoderSurface != null || power.stageInput) "preview stage ${power.secondSize ?: "?"}" else "preview (screen)" },
    ).joinToString(" + ")
    val hdrListed = if (style.liveHdrOff) {
        val listed = runCatching { manager.getCameraCharacteristics(plan.cameraId).availableCaptureRequestKeys.any { it.name == LIVE_HDR_MODE } }.getOrNull()
        ", liveHdrMode key listed ${listed ?: "?"}"
    } else {
        ""
    }
    val line = "camera ${plan.cameraId}: switches ${power.switches}; template ${if (style.template == CameraDevice.TEMPLATE_RECORD) "RECORD" else "PREVIEW"}, " +
        "use case ${streamUseCaseName(power.useCase.takeIf { useCaseSet })}, fps ${plan.fpsRange ?: "default"}, outputs $outputs, " +
        "physical asked ${style.physicalId ?: "none"}, requested $appliedProcessing$hdrListed"
    power.sessionStarted(line, trackHdr = style.liveHdrOff)
}
