package com.streamwizard.irl.media

import android.content.Context
import android.hardware.camera2.CameraManager
import android.os.Build
import android.util.Log
import android.view.Surface
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.atomic.AtomicBoolean
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CaptureStyle
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.PIP_MAX_FPS
import com.streamwizard.irl.media.camera.PIP_TARGET_SIZE
import com.streamwizard.irl.media.camera.PipCamera
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.planCapture
import com.streamwizard.irl.media.gl.GlRotateStage

/**
 * The small camera of a [PipelineVideo] run (SWIRL-347). [beforeMainStart] and [stop] come under
 * the pipeline's lock; a camera error goes to [onLost] with the camera it came from, on that
 * camera's thread (the pipeline drops PiP from its switch thread, never black main frames).
 */
internal class PipelinePip(
    private val context: Context,
    private val control: PipControl,
    /** The camera list (SWIRL-403: [PipelineVideo] also reads the preview stage's input sizes from it). */
    internal val inventory: () -> CameraInventory?,
    private val streamFps: () -> Int,
    /** The front-preview mirror setting, for the front picture of the mixed preview. */
    private val mirrorFront: () -> Boolean,
    /** The stage dropped the preview it drew (GL thread; true: the stage failed); the pipeline calls [previewLost] from its switch thread. */
    private val onPreviewLost: (GlRotateStage, Boolean) -> Unit,
    private val onLost: (PipCamera, String) -> Unit,
) {
    @Volatile private var camera: PipCamera? = null

    /** The stage that draws the preview ([routePreview]) and that preview; under the lock. */
    private var previewStage: GlRotateStage? = null
    private var previewSurface: Surface? = null

    fun isCurrent(cam: PipCamera) = camera === cam

    /** The small camera runs (or is opening into the stage). */
    val active: Boolean get() = camera != null

    /** SWIRL-357 spike: the back camera PiP wants as the main camera, or null. */
    val wantedBackId: String? get() = control.wanted?.backId

    /** SWIRL-357 spike: whether the small camera's session was configured by the last configure call. */
    @Volatile var configured = false
        private set

    /** The streamer wants PiP (SWIRL-373: a run that starts now needs the GL stage). */
    val wanted: Boolean get() = control.wanted != null

    /**
     * Before the main camera ([main]) starts into [stage]: when PiP is wanted, opens the small
     * camera and its stage input (both cameras open before either session is configured).
     * Returns what the main camera calls once open (it configures the small one), or null: no
     * PiP this run, with the reason logged and shown.
     */
    fun beforeMainStart(stage: GlRotateStage?, main: CameraPlan): (() -> Unit)? {
        stop(stage)
        // A queued restart or lens switch during a recovery must not bring PiP back; off for this run stays off.
        if (recovering.get()) {
            if (control.wanted != null) control.turnOff("Picture-in-picture off until the camera is back")
            return null
        }
        val pair = control.wanted ?: return null
        if (stage == null) return drop("the GL stage is not running")
        if (main.cameraId != pair.backId) return drop("the main camera is ${main.cameraId}, not the back camera ${pair.backId}")
        val caps = inventory()?.capabilities(pair.frontId) ?: return drop("camera ${pair.frontId} unreadable")
        val plan = planCapture(caps, minOf(streamFps(), PIP_MAX_FPS), PIP_TARGET_SIZE) ?: return drop("camera ${pair.frontId} has no video size")
        val manager = context.getSystemService(CameraManager::class.java)
        if (Build.VERSION.SDK_INT < 30 || manager == null) return drop("needs Android 11")
        if (PipCamera.concurrentSupported(manager, main, plan) == false) return drop("the phone cannot run ${main.size} and ${plan.size} at once")
        lateinit var cam: PipCamera
        cam = PipCamera(context, plan) { onLost(cam, it) }
        if (!cam.open()) {
            cam.stop()
            return drop("camera ${pair.frontId} did not open")
        }
        val surface = try {
            stage.addPipInput(plan.size, plan.sensorOrientation, plan.facing == Facing.FRONT)
        } catch (e: Exception) {
            cam.stop()
            return drop("${e.message}")
        }
        stage.pipLayout = control.state.value.settings.layout
        stage.mirrorFrontPreview = mirrorFront
        stage.onPipError = { onLost(cam, it) }
        camera = cam
        control.onActive(true)
        Log.i(
            TAG,
            "PiP: camera ${plan.cameraId} at ${plan.size} with main ${main.cameraId} at ${main.size}; " +
                "PiP-mode config: main ${CaptureStyle.PIP}, small one output ${CaptureStyle.PIP}, small session first, then main",
        )
        // On the main camera's thread once it is open: the small session first, the main one after it.
        configured = false
        return {
            configured = cam.configureAndWait(surface)
            if (!configured) Log.w(TAG, "PiP: small session not configured within 2 s; main goes on")
        }
    }

    /** Closes the small camera and removes its stage input; the stream goes on with the main camera alone. */
    fun stop(stage: GlRotateStage?) {
        unroutePreview()
        val cam = camera ?: return
        camera = null
        cam.stop()
        stage?.removePipInput()
        control.onActive(false)
    }

    /**
     * Under the lock (SWIRL-403): [stage], when one runs, draws [preview] (as streamed: PiP, overlay
     * and, with the orientation lock on and the phone turned, the stream's turn too). The camera
     * never writes a preview while it has an encoder: without a stage, or when the stage cannot
     * take it, no preview shows until a restart brings a stage.
     */
    fun routePreview(stage: GlRotateStage?, preview: Surface?) {
        val want = stage.takeIf { preview != null }
        if (want != null && want === previewStage && preview === previewSurface) return
        unroutePreview()
        if (want == null || preview == null || !want.setPreview(preview)) return
        want.onPreviewError = { stageFailed ->
            // A stage failure while PiP runs is the PiP fault path's (onVideoFault: recovery, the restart re-routes the still good preview).
            if (!(stageFailed && camera != null)) onPreviewLost(want, stageFailed)
        }
        previewStage = want
        previewSurface = preview
        control.onPreview(true)
    }

    /** Under the lock: [stage] dropped the preview it drew. True: it was the routed one, now unrouted. */
    fun previewLost(stage: GlRotateStage): Boolean {
        if (previewStage !== stage) return false
        unroutePreview()
        return true
    }

    /** The stage lets go of the preview. */
    private fun unroutePreview() {
        val stage = previewStage ?: return
        previewStage = null
        previewSurface = null
        stage.setPreview(null)
        control.onPreview(false)
    }

    /**
     * A main camera or encoder fault (any thread). While two cameras ran it may be theirs (a
     * concurrent session the phone could not hold): the watchdog's restart comes without PiP,
     * so a refused pair cannot loop the main stream through restarts. True: recover the main
     * camera ([CameraEncodePipeline.recoverWithoutPip]): PiP was running, or was just dropped for
     * a small camera failure ([armRecovery]: the provider may take the main camera down after it).
     */
    fun onVideoFault(): Boolean {
        val active = camera != null
        if (active) control.turnOff("Picture-in-picture off: the stream's camera failed while two cameras ran")
        return active || CaptureClock.nowUs() < recoverUntilUs
    }

    /** A main camera fault in the next [ARMED_US] still starts a recovery (PiP is off by then). */
    fun armRecovery() {
        recoverUntilUs = CaptureClock.nowUs() + ARMED_US
    }

    @Volatile private var recoverUntilUs = Long.MIN_VALUE

    /** The pipeline stopped: a fault of a later run is no longer this PiP drop's. */
    fun disarm() {
        recoverUntilUs = Long.MIN_VALUE
    }

    /** One recovery at a time ([CameraEncodePipeline.recoverWithoutPip]). */
    val recovering = AtomicBoolean(false)

    /** A recovery runs: the watchdog's restart is left out (it still counts it, so the log says why nothing restarted). */
    fun ownsRestarts(): Boolean = recovering.get().also { if (it) Log.i(TAG, "PiP: video restart skipped, the recovery reopens the camera") }

    /** Schedules the recovery's checks (each runs on the pipeline's switch thread, never sleeping there). */
    val recoveryTimer: ScheduledExecutorService get() = sharedTimer

    private fun drop(reason: String): (() -> Unit)? {
        Log.w(TAG, "PiP off: $reason")
        control.onActive(false, "Picture-in-picture off: $reason")
        return null
    }

    private companion object {
        const val TAG = "SwirlPip"
        const val ARMED_US = 10_000_000L

        // One idle daemon thread for every pipeline (the camera test makes one per visit), never shut down.
        val sharedTimer: ScheduledExecutorService by lazy {
            Executors.newSingleThreadScheduledExecutor { Thread(it, "swirl-pip-recovery").apply { isDaemon = true } }
        }
    }
}
