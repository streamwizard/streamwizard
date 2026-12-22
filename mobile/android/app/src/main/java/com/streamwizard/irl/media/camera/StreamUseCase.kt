package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.params.OutputConfiguration
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi

/**
 * The stream use case for the encoder output (SWIRL-113): since the GL stage the camera renders
 * into a SurfaceTexture (GPU usage), so the HAL no longer sees a video encoder and may drop EIS and
 * video tuning. `VIDEO_RECORD` tells it again, on API 33+ when the camera lists it in
 * `SCALER_AVAILABLE_STREAM_USE_CASES`. Null: leave the default. [rejected]: a session failed with
 * it set once, so it stays off.
 */
fun encoderStreamUseCase(sdkInt: Int, available: LongArray?, rejected: Boolean, videoCall: Boolean = false): Long? {
    val wanted = if (videoCall) VIDEO_CALL else VIDEO_RECORD
    // SWIRL-475 test switch: VIDEO_CALL only where listed, else what the app does today.
    if (videoCall && sdkInt >= 33 && !rejected && available?.contains(wanted) == true) return wanted
    return VIDEO_RECORD.takeIf { sdkInt >= 33 && !rejected && available?.contains(it) == true }
}

private val VIDEO_RECORD = CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_VIDEO_RECORD.toLong()
private val VIDEO_CALL = CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_VIDEO_CALL.toLong()

/** A use case's name for the logs. */
fun streamUseCaseName(useCase: Long?): String = when (useCase) {
    null -> "default"
    VIDEO_RECORD -> "VIDEO_RECORD"
    VIDEO_CALL -> "VIDEO_CALL"
    else -> useCase.toString()
}

/** Sets [encoderStreamUseCase] for [cameraId] on [config]; the use case set, or null. [log]: say what was chosen. */
@RequiresApi(33)
fun applyEncoderStreamUseCase(config: OutputConfiguration, manager: CameraManager, cameraId: String, rejected: Boolean, log: Boolean, videoCall: Boolean = false): Long? {
    val available = runCatching {
        manager.getCameraCharacteristics(cameraId).get(CameraCharacteristics.SCALER_AVAILABLE_STREAM_USE_CASES)
    }.getOrNull()
    val useCase = encoderStreamUseCase(Build.VERSION.SDK_INT, available, rejected, videoCall)
    val set = useCase?.takeIf { runCatching { config.setStreamUseCase(it) }.isSuccess }
    if (log) {
        val fellBack = if (videoCall && set != VIDEO_CALL) " (VIDEO_CALL asked, not offered: as today)" else ""
        Log.i("SwirlCamera", "camera $cameraId encoder stream use case: ${streamUseCaseName(set)}$fellBack (available ${available?.joinToString()})")
    }
    return set
}
