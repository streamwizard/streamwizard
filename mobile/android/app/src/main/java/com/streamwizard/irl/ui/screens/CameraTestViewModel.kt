package com.streamwizard.irl.ui.screens

import android.content.Context
import android.util.Log
import android.view.Surface
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.media.CameraEncodePipeline
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.encoder.EncoderRequest
import com.streamwizard.irl.media.recording.LocalRecorder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class CameraTestState(
    val permissionGranted: Boolean = false,
    /** Microphone permission; without it the pipeline records video only. */
    val micGranted: Boolean = false,
    val previewSize: VideoSize? = null,
    val snapshot: PipelineSnapshot? = null,
    val requestedBitrateBps: Int = EncoderRequest.DEFAULT_BITRATE_BPS,
    val allowSoftware: Boolean = false,
    val lastRecording: LocalRecorder.Summary? = null,
    val nowUs: Long = 0,
    /** The camera capability probe (SWIRL-300), as logged under `SwirlCameraProbe`. */
    val cameraProbe: List<String> = emptyList(),
)

/**
 * Runs the camera test pipeline while the screen is in the foreground, the camera permission is
 * granted and the preview surface exists. Pipeline calls run on one control thread.
 */
class CameraTestViewModel(appContext: Context) : ViewModel() {

    private val pipeline = CameraEncodePipeline(appContext)

    /** Lens choice and flip for this screen's pipeline (SWIRL-107). */
    val camera: CameraControl get() = pipeline.cameraControl

    /** Picture-in-picture of this screen's pipeline (SWIRL-347): its preview may be the mixed picture. */
    val pip: PipControl get() = pipeline.pip
    private val control = Executors.newSingleThreadExecutor { Thread(it, "swirl-pipeline-control") }

    private val _state = MutableStateFlow(CameraTestState())
    val state: StateFlow<CameraTestState> = _state.asStateFlow()

    // Main thread only.
    private var surface: Surface? = null
    private var foreground = false

    // Control thread only.
    private var runningOn: Surface? = null

    init {
        control.execute {
            val plan = pipeline.prepare()
            _state.update { it.copy(previewSize = plan?.size, cameraProbe = pipeline.inventory?.probe.orEmpty()) }
        }
        viewModelScope.launch {
            while (isActive) {
                _state.update { it.copy(snapshot = pipeline.snapshot(), nowUs = CaptureClock.nowUs()) }
                delay(500)
            }
        }
    }

    fun onPermissionResult(camera: Boolean, mic: Boolean) {
        val before = _state.value
        _state.update { it.copy(permissionGranted = camera, micGranted = mic) }
        if (before.micGranted != mic) {
            // Restart so the audio side follows the permission.
            control.execute {
                if (runningOn != null) {
                    stopPipeline()
                    runningOn = null
                }
            }
        }
        reconcile()
    }

    fun onForegroundChanged(inForeground: Boolean) {
        foreground = inForeground
        reconcile(wait = !inForeground)
    }

    /** The preview surface at the capture size, or null once destroyed (blocks until released). */
    fun onPreviewSurface(newSurface: Surface?) {
        surface = newSurface
        reconcile(wait = newSurface == null)
    }

    fun setAllowSoftware(allow: Boolean) {
        if (allow == _state.value.allowSoftware) return
        _state.update { it.copy(allowSoftware = allow) }
        control.execute {
            if (runningOn != null) {
                stopPipeline()
                runningOn = null
            }
        }
        reconcile()
    }

    fun setBitrate(bps: Int) {
        _state.update { it.copy(requestedBitrateBps = bps) }
        pipeline.setBitrate(bps)
    }

    fun requestKeyframe() = pipeline.requestKeyframe()

    fun startRecording() = control.execute { pipeline.startRecording() }

    fun stopRecording() = control.execute {
        val summary = pipeline.stopRecording()
        if (summary != null) _state.update { it.copy(lastRecording = summary) }
    }

    private fun reconcile(wait: Boolean = false) {
        val target = surface.takeIf { foreground && _state.value.permissionGranted }
        val s = _state.value
        val task = control.submit {
            if (runningOn === target) return@submit
            if (runningOn != null) stopPipeline()
            runningOn = null
            if (target != null && target.isValid) {
                pipeline.start(target, s.requestedBitrateBps, s.allowSoftware, withAudio = s.micGranted)
                runningOn = target
            }
        }
        if (wait) {
            // surfaceDestroyed / onStop: the camera must be done with the surface on return.
            runCatching { task.get(5, TimeUnit.SECONDS) }.onFailure { Log.w(TAG, "pipeline stop timed out", it) }
        }
    }

    private fun stopPipeline() {
        val summary = pipeline.stopRecording()
        if (summary != null) _state.update { it.copy(lastRecording = summary) }
        pipeline.stop()
    }

    override fun onCleared() {
        control.execute { stopPipeline() }
        control.shutdown()
        control.awaitTermination(5, TimeUnit.SECONDS)
        pipeline.close()
    }

    private companion object {
        const val TAG = "CameraTestViewModel"
    }
}
