package com.streamwizard.irl.media

import android.os.SystemClock
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CaptureStyle
import com.streamwizard.irl.media.camera.FrameGapProbe
import com.streamwizard.irl.media.camera.PipTry
import com.streamwizard.irl.media.camera.restyle

private const val TAG = "SwirlPipTry"

/**
 * SWIRL-357 spike (debug builds, the `pip_try` switch read at the run's start): PiP on or off in
 * the running stream without reopening the main camera ([plan], already on the pair's back
 * camera). Under the pipeline's lock on the switch thread; blocks while cameras open and close
 * (up to 2 s per step). False: not done this way, the caller reopens the main camera as today.
 *
 * - [PipTry.SESSION] (try 1). On: the main session is swapped to the PiP set-up first (never a
 *   second camera next to the normal set-up: that aborted the S24's provider), then the front
 *   camera opens and is configured. Off: the front camera closes, then the main session goes back
 *   to the normal set-up.
 * - [PipTry.PLAIN] (tries 2 and 3). The main camera already runs in the PiP set-up: only the
 *   front camera opens and is configured, or closes; the main session is never touched.
 *
 * Every toggle logs (tag `SwirlPipTry`) each step's time and the main camera's longest frame gap.
 */
internal fun PipelineVideo.pipInPlace(on: Boolean, plan: CameraPlan?, preview: Surface?): Boolean {
    val mode = power.pipTry
    if (mode == PipTry.REOPEN) return false
    val label = "${mode.key} ${if (on) "on" else "off"}"
    val stage = glStage
    val main = camera
    if (stage == null || main == null || encoder == null || plan == null || main.cameraId != plan.cameraId) {
        Log.w(TAG, "$label: no running main camera ${plan?.cameraId} in a GL stage; reopening as today")
        return false
    }
    if (on && pip.wantedBackId != plan.cameraId) {
        Log.w(TAG, "$label: main ${plan.cameraId} is not PiP's back camera ${pip.wantedBackId}; reopening as today")
        return false
    }
    Log.i(TAG, "$label: start; main ${main.cameraId} in ${main.style}")
    main.gapProbe = FrameGapProbe(label, CaptureClock.nowUs(), main.lastCaptureUs) { Log.i(TAG, it) }
    if (on) {
        if (mode == PipTry.SESSION && !step(label, "main session to the PiP set-up") { main.restyle(CaptureStyle.PIP) }) return false
        var configure: (() -> Unit)? = null
        step(label, "front camera opened") { configure = pip.beforeMainStart(stage, plan); configure != null }
        pip.routePreview(stage, preview) // beforeMainStart let go of the preview
        val configureFront = configure
        if (configureFront == null) {
            // PiP dropped (reason logged and shown): the main camera keeps streaming.
            Log.w(TAG, "$label: front camera not started")
            // A failed swap back leaves the main camera without a session: reopen.
            return mode != PipTry.SESSION || step(label, "main session back to the normal set-up") { main.restyle(styleFor(false, plan)) }
        }
        step(label, "front session set up") { configureFront(); pip.configured }
    } else {
        step(label, "front camera closed") { pip.stop(stage); true }
        pip.routePreview(stage, preview) // stop let go of the preview
        if (mode == PipTry.SESSION && !step(label, "main session to the normal set-up") { main.restyle(styleFor(false, plan)) }) return false
    }
    return true
}

/** Runs [block], logs how long it took and whether it worked. */
private inline fun step(label: String, what: String, block: () -> Boolean): Boolean {
    val t0 = SystemClock.elapsedRealtime()
    val ok = block()
    Log.i(TAG, "$label: $what ${if (ok) "in" else "FAILED after"} ${SystemClock.elapsedRealtime() - t0} ms")
    return ok
}
