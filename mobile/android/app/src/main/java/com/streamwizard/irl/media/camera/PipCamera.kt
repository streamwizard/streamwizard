package com.streamwizard.irl.media.camera

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.util.Range
import android.util.Size
import android.view.Surface
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/**
 * The small camera of picture-in-picture (SWIRL-347): plain Camera2, one output (the GL stage's
 * PiP input), the plain [CaptureStyle.PIP] (preview template, nothing else set but the fps range). Concurrent cameras must all be open before
 * any session is configured, so [open] only opens (and blocks until it is), and [configure] comes
 * once the main camera is open too. Errors after a successful open go to [onError] (not while stopping); the caller drops
 * PiP, the main camera keeps streaming. Camera state lives on its own thread.
 */
class PipCamera(
    context: Context,
    val plan: CameraPlan,
    private val onError: (String) -> Unit,
) {
    private val appContext = context.applicationContext
    private val manager = appContext.getSystemService(CameraManager::class.java)
    private val thread = HandlerThread("swirl-pip-camera").apply { start() }
    private val handler = Handler(thread.looper)
    private val executor = Executor { handler.post(it) }

    // Camera thread only.
    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var surface: Surface? = null
    private var stopping = false
    private var stopLatch: CountDownLatch? = null

    /** An `openCamera` whose callback has not come yet: a stop waits for it and closes that camera. */
    private var opening = false

    /** A stop timed out: the thread ends only once the camera has closed, so a late open is not leaked. */
    private var quitWhenClosed = false

    /** Opens the camera; blocks up to 2 s. False: not open (call [stop] anyway). */
    @SuppressLint("MissingPermission") // checked right here
    fun open(): Boolean {
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return false
        val opened = CountDownLatch(1)
        var ok = false
        handler.post {
            val callback = object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    opening = false
                    if (stopping) {
                        camera.close()
                    } else {
                        device = camera
                        ok = true
                        configureIfReady()
                    }
                    opened.countDown()
                }

                override fun onDisconnected(camera: CameraDevice) = failed(camera, "camera ${plan.cameraId} disconnected", opened)

                override fun onError(camera: CameraDevice, error: Int) = failed(camera, "camera ${plan.cameraId} error $error", opened)

                override fun onClosed(camera: CameraDevice) {
                    if (device === camera) device = null
                    if (stopping) stopLatch?.countDown()
                    if (quitWhenClosed) thread.quitSafely()
                }
            }
            try {
                opening = true
                manager.openCamera(plan.cameraId, callback, handler)
            } catch (e: Exception) {
                opening = false
                Log.w(TAG, "cannot open camera ${plan.cameraId} (${e.javaClass.simpleName})")
                opened.countDown()
            }
        }
        return opened.await(TIMEOUT_S, TimeUnit.SECONDS) && ok
    }

    /** Counted down once this camera's session is configured, failed, or will not come. */
    private val configured = CountDownLatch(1)

    /**
     * Configures the session into [target] (call it after every camera of the pair is open) and
     * waits up to 2 s for it, so the main camera's session is configured after this one, never at
     * the same moment (SWIRL-347: the S24 provider). Call it on the main camera's thread.
     */
    fun configureAndWait(target: Surface): Boolean {
        handler.post {
            surface = target
            if (!configureIfReady()) configured.countDown()
        }
        return configured.await(TIMEOUT_S, TimeUnit.SECONDS)
    }

    /** Closes the camera; blocks up to 2 s. */
    fun stop() {
        val done = CountDownLatch(1)
        val posted = handler.post {
            stopping = true
            configured.countDown()
            stopLatch = done
            runCatching { session?.close() }
            session = null
            val d = device
            when {
                d != null -> d.close() // onClosed counts down
                opening -> Unit // onOpened sees stopping and closes it
                else -> done.countDown()
            }
        }
        if (!posted) return
        if (done.await(TIMEOUT_S, TimeUnit.SECONDS)) {
            thread.quitSafely()
        } else {
            Log.w(TAG, "PiP camera close timed out")
            handler.post { if (device == null && !opening) thread.quitSafely() else quitWhenClosed = true }
        }
    }

    private fun failed(camera: CameraDevice, message: String, opened: CountDownLatch) {
        opening = false
        val wasOpen = device === camera
        camera.close()
        opened.countDown()
        if (wasOpen && !stopping) onError(message)
    }

    /** Camera thread: true when a session is being created (its callback ends [configured]). */
    private fun configureIfReady(): Boolean {
        val camera = device ?: return false
        val target = surface ?: return false
        if (stopping || session != null || Build.VERSION.SDK_INT < 28) return false
        val callback = object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(s: CameraCaptureSession) {
                configured.countDown()
                if (stopping) {
                    s.close()
                    return
                }
                session = s
                repeat()
            }

            override fun onConfigureFailed(s: CameraCaptureSession) {
                configured.countDown()
                if (!stopping) onError("camera ${plan.cameraId}: session not configured")
            }
        }
        return try {
            camera.createCaptureSession(SessionConfiguration(SessionConfiguration.SESSION_REGULAR, listOf(OutputConfiguration(target)), executor, callback))
            true
        } catch (e: Exception) {
            if (!stopping) onError("camera ${plan.cameraId}: ${e.javaClass.simpleName}")
            false
        }
    }

    private fun repeat() {
        val s = session ?: return
        val target = surface ?: return
        try {
            val builder = s.device.createCaptureRequest(CaptureStyle.PIP.template)
            builder.addTarget(target)
            plan.fpsRange?.let {
                builder.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(it.lower, it.upper))
            }
            s.setRepeatingRequest(builder.build(), null, handler)
            Log.i(TAG, "PiP camera ${plan.cameraId} at ${plan.size}")
        } catch (e: Exception) {
            if (!stopping) onError("camera ${plan.cameraId}: ${e.javaClass.simpleName}")
        }
    }

    companion object {
        private const val TAG = "SwirlPip"
        private const val TIMEOUT_S = 2L

        /**
         * `isConcurrentSessionConfigurationSupported` for [main] and [small] together, each as
         * its session really is while PiP runs ([CaptureStyle.PIP]): main one output into the GL
         * stage (the stage draws the preview; realtime timestamps on API 33+), small one output. Session parameters (EIS) cannot be given without an open camera: a
         * main session that fails on them anyway turns PiP off for the restart
         * (`PipelinePip.onVideoFault`). Null: the phone could not be asked (the caller tries anyway).
         */
        @RequiresApi(30)
        fun concurrentSupported(manager: CameraManager, main: CameraPlan, small: CameraPlan): Boolean? = try {
            val callback = object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) = Unit

                override fun onConfigureFailed(s: CameraCaptureSession) = Unit
            }
            fun config(size: VideoSize, shared: Boolean): SessionConfiguration {
                val out = OutputConfiguration(Size(size.width, size.height), SurfaceTexture::class.java)
                // Main: realtime timestamps like Camera2VideoSource; no sharing or use case in PiP mode (CaptureStyle.PIP).
                if (shared && Build.VERSION.SDK_INT >= 33) out.setTimestampBase(OutputConfiguration.TIMESTAMP_BASE_REALTIME)
                return SessionConfiguration(SessionConfiguration.SESSION_REGULAR, listOf(out), Executor { it.run() }, callback)
            }
            manager.isConcurrentSessionConfigurationSupported(
                mapOf(main.cameraId to config(main.size, shared = true), small.cameraId to config(small.size, shared = false)),
            )
        } catch (e: Exception) {
            Log.w(TAG, "concurrent configuration not checked (${e.javaClass.simpleName})")
            null
        }
    }
}
