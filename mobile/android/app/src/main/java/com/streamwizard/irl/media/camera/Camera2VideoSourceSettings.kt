package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.util.Log
import android.view.Surface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import com.streamwizard.irl.media.camera.Camera2VideoSource.Companion.TAG

// Move-only split of [Camera2VideoSource] (file size limit, SWIRL-112): live settings that repeat the request or rebuild the session.

/** The torch setting changed (SWIRL-111): a new repeating request, no session restart. */
fun Camera2VideoSource.refreshTorch() {
    handler.post { repeatWithNewSettings() }
}

/** White balance, anti-flicker (SWIRL-110) or infinity focus (SWIRL-436) changed: a new repeating request, no session restart. */
fun Camera2VideoSource.refreshImage() {
    handler.post {
        val st = imageState()
        Log.i(TAG, "image: ${st.whiteBalance} -> awb ${chooseAwbMode(st.whiteBalance, plan.awbModes)}, ${st.antiFlicker} -> antibanding ${chooseAntibandingMode(st.antiFlicker, plan.antibandingModes)}, infinity focus ${infinityFocusActive(st.infinityFocus, plan.focusSupport)}")
        repeatWithNewSettings()
    }
}

/**
 * Focus/exposure (SWIRL-109) in output-frame coordinates ([sensorPoint]): a new repeating
 * request, plus the AF triggers of a new tap ([newTap]) or of going back to auto, sent once.
 */
fun Camera2VideoSource.setFocusExposure(fe: FocusExposure, newTap: Boolean) {
    if (!focus.request(fe, newTap)) return
    handler.post {
        // Without a session (restart, rebuild) the triggers are dropped here: onConfigured sends them ([focusOnNewSession]).
        repeatWithNewSettings(focus.take(afTriggersUsable))
        scheduleFocusLock()
    }
}

/**
 * Camera thread, a new session's first repeating request was just set: its AF starts over, so
 * a tapped point scans again and a lock waits for AE again (also a front mirror rebuild or a
 * RECONFIGURE preview change). [triggers] come from [FocusExposureRequests.newSession], taken
 * before that request was built.
 */
internal fun Camera2VideoSource.focusOnNewSession(s: CameraCaptureSession, targets: List<Surface>, triggers: List<Int>) {
    // A failed trigger only costs the AF scan: log it, do not count it as a camera failure.
    try {
        triggers.forEach { s.capture(buildRequest(s.device, targets, it), captureCallback, handler) }
    } catch (e: CameraAccessException) {
        Log.w(TAG, "AF trigger on the new session failed: ${e.reason}")
    } catch (e: IllegalStateException) {
        Log.w(TAG, "AF trigger on the new session failed: session closed")
    }
    scheduleFocusLock()
}

/** AF triggers only where AF scans at a point and infinity focus (SWIRL-436) does not hold AF off. */
internal val Camera2VideoSource.afTriggersUsable: Boolean
    get() = plan.afPointUsable && !infinityFocusActive(imageState().infinityFocus, plan.focusSupport)

/** A long-press AE lock waits: lock after [FocusExposureRequests.AE_LOCK_DELAY_MS] unless replaced. */
private fun Camera2VideoSource.scheduleFocusLock() {
    if (!focus.waitingForLock) return
    val token = focus.lockToken
    handler.postDelayed({ if (focus.lockNow(token)) repeatWithNewSettings() }, FocusExposureRequests.AE_LOCK_DELAY_MS)
}

/**
 * The mirror setting changed: a front camera's own preview rebuilds its session (a short gap) to
 * apply it. SWIRL-403: with an encoder the camera has no preview output; the stage reads the setting per frame.
 */
fun Camera2VideoSource.refreshMirror() {
    handler.post {
        val s = session ?: return@post
        // SWIRL-475 switch 3: the only output is the preview stage's input, which the stage mirrors.
        if (encoderSurface != null || sessionPreview == null || power.stageInput) return@post
        if (plan.facing != Facing.FRONT || stopping || pendingPlan != null) return@post
        if (configuring || closingSession != null) return@post
        Log.i(TAG, "mirror setting changed: rebuilding the capture session")
        closeForReconfigure(s)
    }
}

/** Camera thread: the same targets again with the current settings (zoom), then one-shot AF triggers (SWIRL-109). */
internal fun Camera2VideoSource.repeatWithNewSettings(afTriggers: List<Int> = emptyList()) {
    val s = session ?: return
    if (stopping || pendingPlan != null || configuring || closingSession != null) return
    try {
        setRepeating(s, repeatingTargets)
        afTriggers.forEach { s.capture(buildRequest(s.device, repeatingTargets, it), captureCallback, handler) }
    } catch (e: CameraAccessException) {
        Log.w(TAG, "repeating request with new settings failed: ${e.reason}")
    } catch (e: IllegalStateException) {
        sessionLost()
    }
}

/**
 * SWIRL-357 spike, try 1: the open camera gets a new session in [newStyle] on the same outputs,
 * created while the old one still runs (Camera2's fastest swap: the framework closes the old
 * one, whose onClosed is not a [closingSession]). Blocks up to 2 s. True: configured; false:
 * nothing to swap (no running session, or one being rebuilt), failed, or not in time.
 */
fun Camera2VideoSource.restyle(newStyle: CaptureStyle): Boolean {
    val done = CountDownLatch(1)
    var ok = false
    val callback = { configured: Boolean ->
        ok = configured
        done.countDown()
    }
    val posted = handler.post {
        val camera = device
        if (stopping || camera == null || session == null || configuring || closingSession != null) {
            Log.w(TAG, "restyle: no running session to swap")
            done.countDown()
            return@post
        }
        style = newStyle
        restyled = callback
        createSession(camera)
    }
    if (posted && done.await(2, TimeUnit.SECONDS)) return ok // ok: written before the countDown (happens-before)
    // Late: a session that still comes goes on as a normal one (the caller reopens anyway).
    handler.post { if (restyled === callback) restyled = null }
    return false
}
