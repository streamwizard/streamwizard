package com.streamwizard.irl.media

import android.util.Log
import java.util.concurrent.TimeUnit
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.media.camera.CaptureStyle
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.PIP_RECOVERY_FIRST_MS
import com.streamwizard.irl.media.camera.PIP_RECOVERY_MAX_CHECKS
import com.streamwizard.irl.media.camera.PIP_RECOVERY_RESTARTS
import com.streamwizard.irl.media.camera.PIP_RECOVERY_SETTLE_MS
import com.streamwizard.irl.media.camera.PipRecoveryStep
import com.streamwizard.irl.media.camera.pipRecoveryStep
import com.streamwizard.irl.media.camera.PipCamera
import com.streamwizard.irl.media.camera.PipPair
import com.streamwizard.irl.media.camera.PipPort
import com.streamwizard.irl.media.gl.GlRotateStage
import com.streamwizard.irl.media.gl.PipLayout

private const val TAG = "SwirlPip"

/** The back camera of [pair] at its own zoom (the lens PiP's main camera runs on). */
private fun mainLens(lenses: List<LensOption>, pair: PipPair): LensOption? =
    lenses.firstOrNull { it.cameraId == pair.backId && it.isMain } ?: lenses.firstOrNull { it.cameraId == pair.backId }

/** With PiP wanted, the lens a run starts on (SWIRL-347): the pair's back camera, whatever the saved start camera. */
internal fun CameraEncodePipeline.pipMainLens(inv: CameraInventory): LensOption? = pip.wanted?.let { mainLens(inv.lenses, it) }

/** The pipeline side of [com.streamwizard.irl.media.camera.PipControl] (SWIRL-347). */
internal fun CameraEncodePipeline.newPipPort(): PipPort = object : PipPort {
    override fun prepareMain(pair: PipPair) {
        if (selection.plan?.cameraId == pair.backId) return
        val lens = inventory?.let { mainLens(it.lenses, pair) } ?: return
        Log.i(TAG, "PiP: main camera to ${lens.cameraId} first")
        cameraControl.selectLens(lens.key)
    }

    /**
     * On: the main camera is reopened through the GL stage on the same encoder (a switch to the
     * same camera), with the small camera opened before it ([PipelinePip.beforeMainStart]).
     * Off: the main camera is reopened alone, back in its normal set-up ([CaptureStyle.NORMAL]:
     * the PiP one is plainer). Not running: the next start applies it.
     */
    override fun applyPip(on: Boolean) = synchronized(lock) {
        if (!running) return@synchronized
        if (!on) {
            if (!video.pip.active) return@synchronized
            if (video.pipInPlace(false, selection.plan, previewSurface)) return@synchronized
            Log.i(TAG, "PiP off: main camera reopened alone")
            switchKeepingEncoder(selection.zoom, CaptureClock.nowUs())
            return@synchronized
        }
        // PiP off for this run stays off while the main camera is being recovered.
        if (video.pip.recovering.get()) {
            pip.turnOff("Picture-in-picture off until the camera is back")
            return@synchronized
        }
        // Already running on the pair's back camera (the lens switch before it opened PiP): no second gap.
        if (video.pip.active && selection.plan?.cameraId == pip.wanted?.backId) return@synchronized
        if (!video.pip.active && video.pipInPlace(true, selection.plan, previewSurface)) return@synchronized
        switchKeepingEncoder(selection.zoom, CaptureClock.nowUs())
    }

    override fun applyLayout(layout: PipLayout) {
        video.glStage?.pipLayout = layout
    }
}

/**
 * A camera or GL thread: the small camera [cam] failed. PiP goes off for this run. Main fine: it
 * reopens alone on the same encoder in its normal set-up (as on a PiP switch-off). Main faulted
 * too: the recovery. A main fault soon after still starts one ([PipelinePip.armRecovery]).
 */
internal fun CameraEncodePipeline.onPipLost(cam: PipCamera, message: String) {
    Log.w(TAG, "PiP camera failed: $message")
    // A closed pipeline's thread rejects it: nothing left to drop then.
    runCatching {
        switchThread.execute {
            synchronized(lock) {
                if (!video.pip.isCurrent(cam)) return@synchronized
                dropPipKeepingMain("Picture-in-picture off: second camera stopped ($message)")
            }
        }
    }
}

/**
 * The GL thread: [stage] dropped the preview it drew. While PiP runs, PiP goes off and the main
 * camera reopens in its normal set-up. SWIRL-403: the preview never goes to the camera; after a
 * stage failure ([stageFailed]) the recovery reopens the video half, whose new stage draws it
 * again (also before live, where no watchdog restarts); a failed preview surface waits for the
 * screen's next one.
 */
internal fun CameraEncodePipeline.onPipPreviewLost(stage: GlRotateStage, stageFailed: Boolean) {
    runCatching {
        switchThread.execute {
            synchronized(lock) {
                if (!video.pip.previewLost(stage)) return@synchronized
                if (video.pip.active) {
                    // That surface failed: the main camera reopens without it; the screen attaches its next one.
                    previewSurface = null
                    dropPipKeepingMain("Picture-in-picture off: the preview could not show it")
                } else if (stageFailed && stage === video.previewOnlyStage) {
                    // shortcut: a failed bypass preview stage leaves the preview dark until the next video restart (the stream never restarts for it); add a lighter re-make if it shows up in the field.
                    Log.w("SwirlPipeline", "preview stage failed: no preview until the next video restart")
                } else if (stageFailed) {
                    recoverWithoutPip("the GL stage failed")
                }
            }
        }
    }
}

/** Under the lock: PiP off for this run; main reopened alone on the same encoder, or recovered when it faulted. */
private fun CameraEncodePipeline.dropPipKeepingMain(reason: String) {
    pip.turnOff(reason)
    video.pip.armRecovery()
    if (videoFault != null) {
        recoverWithoutPip(reason)
    } else if (running) {
        switchKeepingEncoder(selection.zoom, CaptureClock.nowUs())
    }
}

/** Where one recovery stands: the run it last restarted or adopted, its reopens and checks. */
private class PipRecoveryRun(var ourRunUs: Long?, var restarts: Int = 0, var checks: Int = 0)

/**
 * Any thread: a camera failed while PiP ran ([reason]; PiP is already off for this run). Checks
 * scheduled off the switch thread ([PIP_RECOVERY_FIRST_MS], then [PIP_RECOVERY_SETTLE_MS] after
 * each) reopen the main camera alone until it delivers frames ([pipRecoveryStep]), also before
 * live where no watchdog restarts it. A run someone else restarted (the watchdog, a new start)
 * is waited for, not restarted on top.
 */
internal fun CameraEncodePipeline.recoverWithoutPip(reason: String) {
    if (!video.pip.recovering.compareAndSet(false, true)) return
    Log.w(TAG, "PiP: recovering the main camera alone ($reason)")
    scheduleRecoveryCheck(PipRecoveryRun(videoRunStartedUs), PIP_RECOVERY_FIRST_MS)
}

private fun CameraEncodePipeline.scheduleRecoveryCheck(run: PipRecoveryRun, delayMs: Long) {
    val scheduled = runCatching {
        video.pip.recoveryTimer.schedule({
            runCatching { switchThread.execute { recoveryCheck(run) } }.onFailure { video.pip.recovering.set(false) }
        }, delayMs, TimeUnit.MILLISECONDS)
    }
    if (scheduled.isFailure) video.pip.recovering.set(false)
}

private fun CameraEncodePipeline.recoveryCheck(r: PipRecoveryRun) {
    val nextMs: Long? = synchronized(lock) {
        r.checks++
        val runUs = videoRunStartedUs
        // Since the run, or since its latest switch (a reopen on the same encoder): older frames are the old camera's.
        val since = runUs?.let { maxOf(it, videoSwitchStartedUs ?: it) }
        val frames = since != null && (lastVideoUs() ?: Long.MIN_VALUE) >= since
        val step = pipRecoveryStep(
            running, videoFault != null, frames, runUs == r.ourRunUs,
            PIP_RECOVERY_RESTARTS - r.restarts, PIP_RECOVERY_MAX_CHECKS - r.checks,
        )
        when (step) {
            PipRecoveryStep.STOPPED -> null
            PipRecoveryStep.BACK -> null.also { Log.i(TAG, "PiP: main camera back alone") }
            PipRecoveryStep.GIVE_UP -> null.also { Log.w(TAG, "PiP: main camera still not back after ${r.restarts} reopens") }
            PipRecoveryStep.WAIT -> PIP_RECOVERY_SETTLE_MS.also { r.ourRunUs = runUs }
            PipRecoveryStep.RESTART -> {
                r.restarts++
                restartVideoLocked()
                r.ourRunUs = videoRunStartedUs
                PIP_RECOVERY_SETTLE_MS
            }
        }
    }
    if (nextMs == null) video.pip.recovering.set(false) else scheduleRecoveryCheck(r, nextMs)
}
