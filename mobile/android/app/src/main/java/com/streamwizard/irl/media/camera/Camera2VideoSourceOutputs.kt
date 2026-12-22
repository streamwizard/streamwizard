package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.params.OutputConfiguration
import android.os.Build
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.camera.Camera2VideoSource.Companion.TAG

// Move-only split of [Camera2VideoSource] (file size limit, SWIRL-109): output configurations (mirror, timestamp base, stream use case).

internal fun Camera2VideoSource.outputConfiguration(surface: Surface): OutputConfiguration {
    val config = OutputConfiguration(surface)
    if (surface === encoderSurface) {
        applyEncoderOutput(config)
        applyEncoderMirror(config)
    } else if (encoderSurface != null || power.stageInput) {
        // SWIRL-403: a preview stage's input, mirrored as the stage's own input would be (the stage mirrors the preview).
        applyEncoderMirror(config)
    } else {
        applyPreviewMirror(config)
    }
    // SWIRL-475 test switch 6: the logical camera's main physical camera.
    style.physicalId?.let { if (Build.VERSION.SDK_INT >= 28) config.setPhysicalCameraId(it) }
    return config
}

/** The stream is never mirrored: `MIRROR_MODE_NONE` on API 33+ (below that MediaCodec is not mirrored). */
internal fun Camera2VideoSource.applyEncoderMirror(config: OutputConfiguration) {
    val mode = encoderMirrorMode(Build.VERSION.SDK_INT) ?: return
    if (Build.VERSION.SDK_INT >= 33) config.mirrorMode = mode
}

/**
 * The preview's mirror mode ([previewMirrorMode]). Tells [onPreviewUpsideDown] whether the mode it
 * really got turns the picture 180 ([previewUpsideDown]).
 */
internal fun Camera2VideoSource.applyPreviewMirror(config: OutputConfiguration) {
    val front = plan.facing == Facing.FRONT
    val mode = previewMirrorMode(Build.VERSION.SDK_INT, front, mirrorFrontPreview())
    val applied = mode?.takeIf {
        try {
            if (Build.VERSION.SDK_INT >= 33) config.mirrorMode = mode
            true
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "preview mirror mode $mode not accepted: ${e.message}")
            false
        }
    }
    onPreviewUpsideDown(previewUpsideDown(Build.VERSION.SDK_INT, front, plan.sensorOrientation, applied))
}

/**
 * The encoder output (the GL stage's SurfaceTexture since SWIRL-113, which passes each
 * frame's timestamp on to the encoder) gets `TIMESTAMP_BASE_REALTIME` on API 33+, so its
 * frames carry BOOTTIME timestamps whatever the consumer (§3.4), and the stream use case
 * ([encoderStreamUseCase]) so the HAL still tunes it as video.
 */
internal fun Camera2VideoSource.applyEncoderOutput(config: OutputConfiguration) {
    if (Build.VERSION.SDK_INT < 33) return
    config.setTimestampBase(OutputConfiguration.TIMESTAMP_BASE_REALTIME)
    // SWIRL-347: no use case with PiP (the S24 provider aborted on it with a second camera).
    val log = useCaseLoggedFor != plan.cameraId
    power.useCase = if (style.streamUseCase) applyEncoderStreamUseCase(config, manager, plan.cameraId, useCaseRejected, log, style.videoCall) else null
    useCaseSet = power.useCase != null
    useCaseLoggedFor = plan.cameraId
}

/** What a failed capture session tries next ([sessionRetry]). */
internal enum class SessionRetry { WITHOUT_PHYSICAL, WITHOUT_USE_CASE, WITHOUT_SECOND_OUTPUT, NONE }

/**
 * SWIRL-403: first without the stream use case (keeps the preview: phones that reject
 * `VIDEO_RECORD` still show it), then without the preview stage's second output (the stream goes
 * on). Each step clears its own input ([useCaseSet], [secondOutput]), so at most two retries.
 * SWIRL-475 test switch 6 ([physical]: outputs on a physical camera) is dropped first, a third retry.
 */
internal fun sessionRetry(stopping: Boolean, useCaseSet: Boolean, secondOutput: Boolean, physical: Boolean = false): SessionRetry = when {
    stopping -> SessionRetry.NONE
    physical -> SessionRetry.WITHOUT_PHYSICAL
    useCaseSet -> SessionRetry.WITHOUT_USE_CASE
    secondOutput -> SessionRetry.WITHOUT_SECOND_OUTPUT
    else -> SessionRetry.NONE
}

/**
 * What a request targets with [preview] (SWIRL-373): the encoder surface and the preview, or
 * only the preview while the encoder idles. Never empty: without a preview the encoder stays in.
 */
internal fun Camera2VideoSource.requestTargets(preview: Surface?): List<Surface> =
    requestTargets(encoderSurface, preview, encoderIdle)

/** [Camera2VideoSource.requestTargets] for given surfaces (generic for the JVM tests). */
internal fun <S : Any> requestTargets(encoder: S?, preview: S?, encoderIdle: Boolean): List<S> =
    listOfNotNull(encoder.takeUnless { encoderIdle && preview != null }, preview)

/**
 * Any thread (SWIRL-373): the encoder idles ([idle], before live) or gets frames again. A new
 * repeating request on the running session, no reconfigure: the encoder's output stays in the
 * session. A session still being set up or changed picks it up in its next step.
 */
fun Camera2VideoSource.setEncoderIdle(idle: Boolean) {
    handler.post {
        if (encoderIdle == idle) return@post
        val was = encoderIdle
        encoderIdle = idle
        val s = session ?: return@post
        if (stopping || pendingPlan != null || configuring || closingSession != null) return@post
        try {
            setRepeating(s, requestTargets(sessionPreview))
        } catch (e: CameraAccessException) {
            // The old request still runs: the flag says what it targets.
            encoderIdle = was
            Log.w(TAG, "repeating request for the encoder failed: ${e.reason}")
            // Going live with an encoder that gets no frames: a fault, so the recovery restarts the video half.
            if (!idle) onError("Camera request for the encoder failed: ${e.reason}")
        } catch (e: IllegalStateException) {
            sessionLost()
        }
    }
}
