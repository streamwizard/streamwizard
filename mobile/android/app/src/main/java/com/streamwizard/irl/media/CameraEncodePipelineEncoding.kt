package com.streamwizard.irl.media

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.util.Log

// SWIRL-373: the video encoder idles while nothing is sent, and the GL bypass ([GlBypassSwitch]).
// SWIRL-383: the microphone's AAC encoder is off with it (capture and the meters run on).

private const val TAG = "SwirlPipeline"

/**
 * Control thread ([StreamingPipeline.setVideoEncoding]): the encoder gets the camera's frames
 * ([on]) or idles. On: the video half restarts first, before any frame goes out, when it should
 * run the other way now ([PipelineVideo.goLive]: a bypassed run turned or with PiP or overlay
 * takes the stage, a staged run that fits bypass drops it); else the frames pause on purpose
 * until the encoder's first picture, so the watchdog gives them its start grace.
 */
internal fun CameraEncodePipeline.applyVideoEncoding(on: Boolean): Unit = synchronized(lock) {
    audio?.setEncoding(on) // SWIRL-383: async, the codec starts on the encoder thread (a fresh AUDIO_CONFIG first)
    if (video.encoding == on) return
    Log.i(TAG, "video encoder ${if (on) "fed" else "idle (nothing sent)"}")
    val goLive = if (on && running) video.goLive() else GoLiveVideo.KEEP
    // SWIRL-475 camera power test: a pre-live camera set-up (lower fps, no encoder) ends with a restart
    // at Go Live and comes back with one at stream end.
    val powerRestart = running && video.power.restartAtGoLive
    if (!on && powerRestart) {
        video.encoding = false
        video.glBypass.streamEnded()
        Log.i(TAG, "camera power test (${video.power}): stream ended, restarting the video half in the pre-live set-up")
        restartVideoLocked()
        return
    }
    if (goLive != GoLiveVideo.KEEP || (on && powerRestart)) {
        // Not fed first: the restart's new camera (and stage) start fed, no frame of the old run goes out.
        video.encoding = true
        if (goLive == GoLiveVideo.KEEP) {
            Log.i(TAG, "camera power test (${video.power}): going live restarts the video half")
        } else {
            Log.i(TAG, "GL bypass: going live ${if (goLive == GoLiveVideo.RESTART_BYPASSED) "can skip" else "needs"} the GL stage, restarting the video half")
        }
        restartVideoLocked()
        return
    }
    video.feedEncoder(on)
    if (on && running) videoSwitchStartedUs = CaptureClock.nowUs()
}

/**
 * Under the lock: a run in GL bypass that now needs the stage ([PipelineVideo.restartForStage])
 * restarts its video half, which starts the stage. True when it did. While live that is a
 * short gap with a new encoder: only after the streamer turned PiP or the overlay on, or
 * (orientation lock off) turned the phone round; the stage then
 * stays for the rest of the stream.
 */
internal fun CameraEncodePipeline.restartIfStageNeeded(): Boolean {
    if (!running || !video.restartForStage(video.encoding)) return false
    Log.i(TAG, "GL bypass: the stream now needs the GL stage, restarting the video half")
    restartVideoLocked()
    return true
}

/**
 * Any thread: the stream's rotation changed; a bypassed run that now needs the stage restarts
 * (switch thread). Checked under the lock only: a turn during a start is seen once it set [PipelineVideo.bypassed].
 */
internal fun CameraEncodePipeline.checkStageForRotation() {
    runCatching { switchThread.execute { synchronized(lock) { restartIfStageNeeded() } } }
}

/** The newest sign of live video: an encoded frame, or while the encoder idles the camera's newest exposure. */
internal fun CameraEncodePipeline.lastVideoUs(): Long? = if (video.encoding) activity.lastVideoUs else video.camera?.lastCaptureUs

/**
 * The newest sign of live audio: an encoded frame, or (SWIRL-383) while the AAC encoder is off the
 * microphone's newest read, and after it was switched on its start grace until its first frame.
 */
internal fun CameraEncodePipeline.lastAudioUs(): Long? = activity.lastAudioUs.let { audio?.lastAudioUs(it) ?: it }

/** A phone or VoIP call holds the microphone (no permission needed for the mode). */
internal fun inCall(context: Context): Boolean {
    val mode = runCatching { context.getSystemService(AudioManager::class.java)?.mode }.getOrNull() ?: return false
    return mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION ||
        (Build.VERSION.SDK_INT >= 30 && mode == AudioManager.MODE_CALL_SCREENING)
}
