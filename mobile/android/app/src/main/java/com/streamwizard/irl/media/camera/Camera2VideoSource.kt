package com.streamwizard.irl.media.camera

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.SessionConfiguration
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import androidx.core.content.ContextCompat
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.TimestampRing
import com.streamwizard.irl.media.VideoSource
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The phone camera through Camera2: one capture session into the encoder input surface and an
 * optional preview, `TEMPLATE_RECORD`, a fixed AE fps range and video stabilization where
 * available. Sensor timestamps flow into the encoder through the surface (§3.4 timestamps).
 *
 * The preview can be attached and detached ([attachPreview]): the session is closed and rebuilt
 * with the new outputs, counted in [reconfigurations]. SWIRL-403: the encoder's stream never
 * shares an output with the preview (a shared preview's buffer queue starved the camera's stream
 * splitter on the S24: 13 fps and freezes). With an encoder the "preview" is a GL stage's input
 * (a GL-bypassed run's small second output, set at [start] and kept), drawn like the encoder's.
 *
 * Camera switch (SWIRL-107): with an encoder the pipeline does not switch a running source: it
 * stops it and starts a new source, into a new GL stage input on the same encoder (SWIRL-293)
 * or else on a new encoder, because a hardware encoder must not get a second camera's buffers
 * (S24 Ultra: green picture). [switchTo] closes the camera and opens
 * another id on the same surfaces, and [switchKeyframe] asks for a keyframe with the new camera's
 * first exposure; the pipeline uses it only without an encoder (preview only). A lens of the same
 * logical camera is only a new `CONTROL_ZOOM_RATIO` ([setZoomRatio]): a new repeating request, no
 * session restart. Errors from the camera closed for a switch (or its sessions) are logged, not
 * passed to `onError`: the pipeline counts `onError` as a failure (SWIRL-123).
 *
 * Mirroring (SWIRL-107): the encoder output is never mirrored; the front camera's preview is
 * mirrored when [mirrorFrontPreview] says so, as far as the API level allows ([MirrorSupport]).
 *
 * All camera state lives on the camera thread; [attachPreview] and [detachPreview] post to it.
 */
class Camera2VideoSource(
    context: Context,
    plan: CameraPlan,
    internal val onError: (String) -> Unit,
    zoomRatio: Float = 1f,
    internal val mirrorFrontPreview: () -> Boolean = { true },
    /** Each preview output configured: whether its mirror mode turns the picture 180 ([previewUpsideDown]); camera thread. */
    internal val onPreviewUpsideDown: (Boolean) -> Unit = {},
    switchKeyframe: SwitchKeyframeTrigger? = null,
    /** White balance and anti-flicker (SWIRL-110), read for every request. */
    internal val imageState: () -> CameraUiState = { CameraUiState() },
) : VideoSource {

    /** Detached by [stop]: a late callback of this camera must not end the next switch (SWIRL-293). */
    @Volatile private var switchKeyframe: SwitchKeyframeTrigger? = switchKeyframe

    private val appContext = context.applicationContext
    internal val manager = appContext.getSystemService(CameraManager::class.java)
    private val thread = HandlerThread("swirl-camera").apply { start() }
    internal val handler = Handler(thread.looper)
    private val executor = Executor { handler.post(it) }

    // Touched on the camera thread only.
    internal var plan: CameraPlan = plan
    private var zoomRatio: Float = zoomRatio
    internal var device: CameraDevice? = null
    internal var session: CameraCaptureSession? = null
    internal var stopping = false
    private var stopLatch: CountDownLatch? = null
    internal var encoderSurface: Surface? = null

    /** An `openCamera` whose callback has not come yet. */
    private var opening = false

    /** The camera to open once the current device has closed ([switchTo]). */
    internal var pendingPlan: CameraPlan? = null

    /**
     * Cameras closed for a switch ([switchTo]): what they or their sessions report afterwards is
     * not a failure ([cameraError]). Weak, so closed devices are not kept.
     */
    private val switchedAway: MutableSet<CameraDevice> = Collections.newSetFromMap(WeakHashMap())

    /** The next configured session is the first of a newly opened camera, not a preview rebuild. */
    private var afterSwitch = false

    /** Focus/exposure (SWIRL-109, [setFocusExposure]); a camera switch starts in auto. */
    internal val focus = FocusExposureRequests()

    /** The targets of the current repeating request (a zoom change repeats them). */
    internal var repeatingTargets: List<Surface> = emptyList()

    /** The camera id that runs or is being opened (any thread). */
    @Volatile
    var cameraId: String = plan.cameraId
        private set

    /** Called on the camera thread each time a camera opens, before its session is configured (SWIRL-347: PiP configures the small camera then). */
    @Volatile var onOpened: (() -> Unit)? = null

    /** How the session is set up ([CaptureStyle], SWIRL-347: plain while PiP runs); set before [start]. */
    @Volatile var style = CaptureStyle.NORMAL

    /** SWIRL-357 spike: told once whether the next session was configured ([restyle]); camera thread. */
    internal var restyled: ((Boolean) -> Unit)? = null

    /** SWIRL-357 spike: measures the gap in this camera's exposures after a PiP toggle. */
    @Volatile internal var gapProbe: FrameGapProbe? = null

    /** SWIRL-475 camera power test switches and the `CamPower` session log. */
    internal val power = CameraPowerState()

    /** Cameras opened after the first one ([switchTo]). */
    @Volatile
    var cameraSwitches: Int = 0
        private set

    /** The preview the caller wants (null: none). */
    private var wantedPreview: Surface? = null

    /** The preview among the outputs of [session] or of the session being configured. */
    internal var sessionPreview: Surface? = null

    internal var configuring = false
    internal var closingSession: CameraCaptureSession? = null
    private var sessionsCreated = 0
    private val detachWaiters = mutableListOf<CountDownLatch>()

    /** `VIDEO_RECORD` on the encoder output of the session being configured; rejected: a session failed with it. */
    internal var useCaseSet = false
    internal var useCaseRejected = false
    internal var useCaseLoggedFor: String? = null

    /** SWIRL-373: with a second output, requests leave the encoder out ([requestTargets]); set before [start], then [setEncoderIdle]. */
    @Volatile internal var encoderIdle = false

    /** Capture sessions configured after the first (each one is a short gap in the encoder's frames). */
    @Volatile
    var reconfigurations: Int = 0
        private set

    /** Recent sensor timestamps (µs, the camera's own clock) for the pipeline's timestamp check. */
    val sensorTimestamps = TimestampRing(128)

    /** Sensor timestamp minus the capture clock when the latest exposure started, in µs. */
    @Volatile
    var sensorLeadUs: Long? = null
        private set

    /** Capture clock at the latest exposure start (SWIRL-373: the camera's health while the encoder idles). */
    @Volatile var lastCaptureUs: Long? = null
        private set

    internal val captureCallback = object : CameraCaptureSession.CaptureCallback() {
        override fun onCaptureStarted(session: CameraCaptureSession, request: CaptureRequest, timestamp: Long, frameNumber: Long) {
            val now = CaptureClock.nowUs()
            gapProbe?.let { if (it.onFrame(now) && gapProbe === it) gapProbe = null }
            lastCaptureUs = now
            sensorTimestamps.add(timestamp / 1_000)
            sensorLeadUs = timestamp / 1_000 - now
            // Only an exposure of the camera that is open now ends a switch, never a late one of the old camera.
            if (session.device === device) switchKeyframe?.onCaptureStarted()
        }

        override fun onCaptureCompleted(session: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
            PipePowerCounters.add(PipeCount.CAMERA_FRAMES)
            power.onResult(result)
        }
    }

    @SuppressLint("MissingPermission") // checked right here; the screen requests it first
    override fun start(encoder: Surface?, preview: Surface?) {
        require(encoder != null || preview != null)
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            onError("Camera permission not granted")
            return
        }
        // With an encoder a GL stage draws every preview: a flag from an earlier preview-only run is stale.
        if (encoder != null) onPreviewUpsideDown(false)
        handler.post {
            encoderSurface = encoder
            wantedPreview = preview
            eis.latch(imageState().processing)
            open(plan.cameraId)
        }
    }

    /**
     * Moves to another camera id on the same surfaces (SWIRL-107): the current camera is closed,
     * then [newPlan]'s camera opened, and its first exposure asks the encoder for a keyframe.
     * [newPlan] must have the surfaces' size. Not for a running hardware encoder: it may keep the
     * first camera's buffer format ([SwitchAction.Reopen]). Returns at once.
     */
    fun switchTo(newPlan: CameraPlan, zoom: Float) {
        cameraId = newPlan.cameraId
        val requestedAtUs = CaptureClock.nowUs()
        handler.post {
            if (stopping) return@post
            Log.i(TAG, "switching camera ${plan.cameraId} -> ${newPlan.cameraId} ($newPlan, zoom $zoom)")
            pendingPlan = newPlan
            zoomRatio = zoom
            requestedZoom = zoom
            switchRequestedAtUs = requestedAtUs
            val d = device
            when {
                d != null -> {
                    switchedAway += d
                    d.close() // onClosed opens the pending camera
                }
                !opening -> openPending()
                else -> Unit // onOpened closes the camera that is opening, then opens this one
            }
        }
    }

    /**
     * A new zoom for the running camera (zoom ratio or crop, [applyZoom]): a new repeating
     * request, no session restart. Calls coalesce: a pinch sends one per touch event, and only
     * the newest waits on the camera thread.
     */
    fun setZoomRatio(ratio: Float) {
        requestedZoom = ratio
        if (!zoomPosted.compareAndSet(false, true)) return
        handler.post {
            zoomPosted.set(false)
            zoomRatio = requestedZoom
            repeatWithNewSettings()
        }
    }

    @Volatile private var requestedZoom: Float = zoomRatio
    private val zoomPosted = AtomicBoolean(false)

    private var switchRequestedAtUs: Long? = null

    private fun openPending() {
        val next = pendingPlan ?: return
        pendingPlan = null
        plan = next
        cameraSwitches++
        afterSwitch = true
        if (encoderSurface == null) eis.latch(imageState().processing) // never under a running encoder
        // Armed only now: every callback of the old camera came before its onClosed.
        switchKeyframe?.arm(switchRequestedAtUs ?: CaptureClock.nowUs())
        open(next.cameraId)
    }

    @SuppressLint("MissingPermission") // checked in start
    private fun open(id: String) {
        try {
            opening = true
            manager.openCamera(id, deviceCallback, handler)
        } catch (e: CameraAccessException) {
            opening = false
            onError("Cannot open camera $id: ${e.reason}")
        } catch (e: SecurityException) {
            opening = false
            onError("Camera permission denied")
        } catch (e: IllegalArgumentException) {
            opening = false
            onError("Camera $id does not exist")
        }
    }

    override fun attachPreview(surface: Surface) {
        handler.post {
            if (wantedPreview !== surface) {
                wantedPreview = surface
                update()
            }
        }
    }

    override fun detachPreview() {
        val done = CountDownLatch(1)
        val posted = handler.post {
            wantedPreview = null
            detachWaiters += done
            update()
        }
        if (posted && !done.await(DETACH_TIMEOUT_MS, TimeUnit.MILLISECONDS)) Log.w(TAG, "preview detach timed out")
    }

    /** SWIRL-475 test switch 7: like [detachPreview], but returns at once (no surface is released here). */
    fun dropPreview() {
        handler.post {
            wantedPreview = null
            update()
        }
    }

    override fun stop() {
        val done = CountDownLatch(1)
        val posted = handler.post {
            stopping = true
            pendingPlan = null
            stopLatch = done
            runCatching { session?.close() }
            session = null
            val d = device
            when {
                d != null -> d.close() // onClosed counts the latch down and releases detach waiters
                opening -> Unit // onOpened sees stopping and closes it
                else -> {
                    releaseDetachWaiters()
                    done.countDown()
                }
            }
        }
        if (posted && !done.await(2, TimeUnit.SECONDS)) Log.w(TAG, "camera close timed out")
        // After a timeout the old camera can still report an exposure; the trigger is the next switch's by now.
        switchKeyframe = null
        thread.quitSafely()
    }

    private val deviceCallback = object : CameraDevice.StateCallback() {
        override fun onOpened(camera: CameraDevice) {
            opening = false
            device = camera
            if (stopping || pendingPlan != null) {
                if (pendingPlan != null) switchedAway += camera
                camera.close()
                return
            }
            onOpened?.invoke()
            update()
        }

        override fun onDisconnected(camera: CameraDevice) {
            opening = false
            camera.close()
            cameraError(camera, "Camera disconnected (in use by another app?)")
        }

        override fun onError(camera: CameraDevice, error: Int) {
            opening = false
            camera.close()
            cameraError(camera, "Camera error $error")
        }

        override fun onClosed(camera: CameraDevice) {
            if (device === camera) device = null
            sessionGone()
            releaseDetachWaiters()
            if (!stopping && pendingPlan != null) {
                openPending()
            } else if (stopping) {
                stopLatch?.countDown()
            }
        }
    }

    /**
     * Camera thread: moves the session one step towards [wantedPreview]. Called after every
     * request and every step that finishes (configured, closed, old sequence completed).
     */
    internal fun update() {
        if (sessionPreview == null) releaseDetachWaiters()
        if (stopping || pendingPlan != null) return
        val camera = device ?: return
        if (configuring || closingSession != null) return
        val s = session
        if (s == null) {
            if (encoderSurface != null || wantedPreview != null) createSession(camera)
            return
        }
        if (wantedPreview !== sessionPreview) closeForReconfigure(s)
    }

    internal fun createSession(camera: CameraDevice) {
        val encoder = encoderSurface
        val preview = wantedPreview
        val targets = listOfNotNull(encoder, preview)
        useCaseSet = false
        try {
            val request = buildRequest(camera, targets)
            val outputs = targets.map(::outputConfiguration)
            val callback = sessionCallback()
            configuring = true
            sessionPreview = preview
            if (Build.VERSION.SDK_INT >= 28) {
                val config = SessionConfiguration(SessionConfiguration.SESSION_REGULAR, outputs, executor, callback)
                // Lets the HAL set up the stream for the fps range / stabilization up front.
                if (style.sessionParameters) config.sessionParameters = request
                camera.createCaptureSession(config)
            } else {
                @Suppress("DEPRECATION")
                camera.createCaptureSession(targets, callback, handler)
            }
        } catch (e: CameraAccessException) {
            configuring = false
            sessionPreview = null
            if (restyleFailed()) return
            onError("Camera session failed: ${e.reason}")
        } catch (e: IllegalArgumentException) {
            configuring = false
            sessionPreview = null
            if (restyleFailed() || retrySession(camera, e.message)) return
            onError("Camera rejected the output surfaces: ${e.message}")
        } catch (e: IllegalStateException) {
            configuring = false
            sessionPreview = null
            if (restyleFailed()) return
            cameraError(camera, "Camera closed while configuring")
        }
    }

    /**
     * Camera thread: a camera, device or session error goes to [onError] (the pipeline counts it
     * as a failure, SWIRL-123) unless it is the expected end of something closed on purpose:
     * while stopping, or from a camera this source closed for a switch ([switchedAway]).
     */
    private fun cameraError(camera: CameraDevice, message: String) {
        when {
            stopping -> Unit
            camera in switchedAway -> Log.i(TAG, "after switching away from camera ${camera.id}: $message (expected)")
            else -> onError(message)
        }
    }

    /** The camera dropped the preview stage's input after a failed session (SWIRL-403): the stage gets no frames this run. */
    @Volatile var secondOutputDropped = false
        private set

    /** A failed session: once more per [sessionRetry] (each step at most once, so bounded). False: no retry left. */
    private fun retrySession(camera: CameraDevice, reason: String?): Boolean {
        when (sessionRetry(stopping, useCaseSet, secondOutput = encoderSurface != null && wantedPreview != null, physical = style.physicalId != null)) {
            SessionRetry.WITHOUT_PHYSICAL -> {
                Log.w("CamPower", "physical ${style.physicalId} refused ($reason); retrying on the logical camera")
                style = style.copy(physicalId = null)
            }
            SessionRetry.WITHOUT_USE_CASE -> {
                useCaseRejected = true
                Log.w(TAG, "session with stream use case VIDEO_RECORD failed ($reason); retrying without it")
            }
            SessionRetry.WITHOUT_SECOND_OUTPUT -> {
                wantedPreview = null
                secondOutputDropped = true
                Log.w(TAG, "session with a second (preview) output failed ($reason); retrying with the encoder alone, no preview this run")
            }
            SessionRetry.NONE -> return false
        }
        createSession(camera)
        return true
    }

    private fun sessionCallback() = object : CameraCaptureSession.StateCallback() {
        override fun onConfigured(s: CameraCaptureSession) {
            configuring = false
            if (stopping) {
                s.close()
                return
            }
            session = s
            val firstOfCamera = afterSwitch
            afterSwitch = false
            if (sessionsCreated++ > 0 && !firstOfCamera) reconfigurations++
            try {
                val afTriggers = focus.newSession(afTriggersUsable)
                val requested = requestTargets(sessionPreview)
                setRepeating(s, requested)
                restyled?.invoke(true)
                restyled = null
                armPowerLog()
                focusOnNewSession(s, requested, afTriggers)
                if (sessionsCreated == 1 || firstOfCamera) {
                    Log.i(TAG, "capturing $plan, zoom $zoomRatio, encoder ${encoderSurface != null}, preview ${sessionPreview != null}, $appliedProcessing")
                } else {
                    Log.i(TAG, "session rebuilt (${reconfigurations} reconfigurations), preview ${sessionPreview != null}")
                }
            } catch (e: CameraAccessException) {
                cameraError(s.device, "Camera request failed: ${e.reason}")
            } catch (e: IllegalStateException) {
                cameraError(s.device, "Camera session closed")
            }
            update()
        }

        override fun onConfigureFailed(s: CameraCaptureSession) {
            // Its device was closed for a switch: expected, and its onClosed resets the state.
            if (s.device in switchedAway) {
                Log.i(TAG, "session of camera ${s.device.id} failed after switching away from it (expected)")
                return
            }
            configuring = false
            sessionPreview = null
            if (restyleFailed() || retrySession(s.device, "configure failed")) return
            onError("Camera session configuration failed for ${plan.size}")
            releaseDetachWaiters()
        }

        override fun onClosed(s: CameraCaptureSession) {
            if (s !== closingSession) return
            closingSession = null
            sessionGone()
            update()
        }
    }

    /**
     * SWIRL-357 spike: a session swap ([restyle]) failed. The old session is already closed by
     * Camera2; no retry and no error: the caller reopens the camera. False: no swap was waiting.
     */
    private fun restyleFailed(): Boolean {
        val cb = restyled ?: return false
        restyled = null
        session = null
        cb(false)
        return true
    }

    /** Closes [s]; its onClosed rebuilds the session with the wanted outputs. */
    internal fun closeForReconfigure(s: CameraCaptureSession) {
        if (closingSession != null) return
        closingSession = s
        s.close()
    }

    /** The session was closed under us (camera error): forget it and rebuild if the device lives. */
    internal fun sessionLost() {
        sessionGone()
        update()
    }

    private fun sessionGone() {
        session = null
        sessionPreview = null
        configuring = false
    }

    private fun releaseDetachWaiters() {
        detachWaiters.forEach(CountDownLatch::countDown)
        detachWaiters.clear()
    }

    internal fun setRepeating(s: CameraCaptureSession, targets: List<Surface>) {
        s.setRepeatingRequest(buildRequest(s.device, targets), captureCallback, handler)
        repeatingTargets = targets
    }

    /** Every request and the session parameters: live image settings with the latched EIS ([EisLatch]). */
    internal fun buildRequest(camera: CameraDevice, targets: List<Surface>, afTrigger: Int? = null): CaptureRequest {
        val image = imageState().let { it.copy(processing = eis.apply(it.processing)) }
        appliedProcessing = chooseProcessing(plan.processing, image.processing, Build.VERSION.SDK_INT).takeIf { style.processing }
        return buildCaptureRequest(camera, targets, plan, zoomRatio, image, focus.applied, afTrigger, style)
    }

    private val eis = EisLatch()

    /** EIS/OIS/NR of the latest request (SWIRL-112), for the snapshot and the log. */
    @Volatile
    var appliedProcessing: CameraProcessing? = null
        private set

    companion object {
        internal const val TAG = "SwirlCamera"

        /** How long [detachPreview] waits for the camera to let go of the preview. */
        const val DETACH_TIMEOUT_MS = 2_000L
    }
}
