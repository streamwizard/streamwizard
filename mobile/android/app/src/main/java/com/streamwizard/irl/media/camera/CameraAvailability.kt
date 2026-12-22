package com.streamwizard.irl.media.camera

import android.content.Context
import android.hardware.camera2.CameraManager
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Tells when a camera becomes free for this app (SWIRL-168), so the stream can restart its video
 * at once when another app lets go of the camera instead of waiting for its next backoff step.
 * `stream.StreamController` starts it while it streams and stops it with the stream.
 */
interface CameraAvailability {
    /**
     * Reports the id of every camera that becomes available to [onAvailable], on the main thread,
     * until [stop]. Android also reports every camera that is free right now just after the start.
     * A second start replaces the first listener.
     */
    fun start(onAvailable: (cameraId: String) -> Unit)

    /** No more reports; safe to call when not started. */
    fun stop()
}

/** Reports nothing (no camera service; the default for tests that do not need it). */
object NoCameraAvailability : CameraAvailability {
    override fun start(onAvailable: (cameraId: String) -> Unit) = Unit

    override fun stop() = Unit
}

/**
 * [CameraAvailability] from `CameraManager.AvailabilityCallback`, delivered on the main looper
 * (the stream controller's thread). Only `onCameraAvailable` counts: the ids are the ones in
 * `getCameraIdList` (on a logical multi-camera such as the S24's back camera, the logical id; the
 * physical sub-cameras' own callbacks are not used, the pipeline never opens one by itself).
 * Main thread only.
 */
class CameraManagerAvailability(context: Context) : CameraAvailability {
    private val manager: CameraManager? = context.getSystemService(CameraManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private var callback: CameraManager.AvailabilityCallback? = null

    override fun start(onAvailable: (cameraId: String) -> Unit) {
        stop()
        val m = manager ?: return
        val cb = object : CameraManager.AvailabilityCallback() {
            override fun onCameraAvailable(cameraId: String) = onAvailable(cameraId)
        }
        try {
            m.registerAvailabilityCallback(cb, handler)
            callback = cb
        } catch (e: RuntimeException) {
            Log.w(TAG, "camera availability not watched (${e.javaClass.simpleName})")
        }
    }

    override fun stop() {
        val cb = callback ?: return
        callback = null
        runCatching { manager?.unregisterAvailabilityCallback(cb) }
    }

    private companion object {
        const val TAG = "SwirlCamera"
    }
}
