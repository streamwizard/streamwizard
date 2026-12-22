package com.streamwizard.irl.media

import android.os.Build
import android.util.Log
import com.streamwizard.irl.media.camera.Camera2VideoSource
import com.streamwizard.irl.media.camera.CameraDevicePort
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.FocusExposure
import com.streamwizard.irl.media.camera.FocusExposureSupport
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.SwitchAction
import com.streamwizard.irl.media.camera.ZoomSupport
import com.streamwizard.irl.media.camera.describeFocus
import com.streamwizard.irl.media.camera.infinityFocusActive
import com.streamwizard.irl.media.camera.meteringRegion
import com.streamwizard.irl.media.camera.previewShownMirrored
import com.streamwizard.irl.media.camera.refreshImage
import com.streamwizard.irl.media.camera.refreshMirror
import com.streamwizard.irl.media.camera.refreshTorch
import com.streamwizard.irl.media.camera.sensorPoint
import com.streamwizard.irl.media.camera.setFocusExposure
import com.streamwizard.irl.media.camera.zoomSupport

/** The pipeline side of the camera controls ([com.streamwizard.irl.media.camera.CameraSwitcher]). */
internal fun CameraEncodePipeline.newDevicePort(): CameraDevicePort = object : CameraDevicePort {
    override fun moveTo(lens: LensOption, zoom: Float): SwitchAction = switchCamera(lens, zoom)

    override fun videoFormat() = video.format

    override fun zoomSupport(lens: LensOption): ZoomSupport =
        inventory?.capabilities(lens.cameraId)?.let { zoomSupport(Build.VERSION.SDK_INT, it.zoomRatioRange, it.maxDigitalZoom) }
            ?: ZoomSupport.NONE

    /** No lock: a pinch sends many; the camera source coalesces them. */
    override fun setZoom(zoom: Float) {
        selection.setZoom(zoom)
        video.camera?.setZoomRatio(zoom)
    }

    override fun hasFlash(lens: LensOption): Boolean = inventory?.capabilities(lens.cameraId)?.hasFlash == true
    override fun processingSupport(lens: LensOption) = inventory?.capabilities(lens.cameraId)?.processingModes?.support(Build.VERSION.SDK_INT)
    override fun antibandingModes(lens: LensOption) = inventory?.capabilities(lens.cameraId)?.antibandingModes.orEmpty()

    override fun torchChanged() {
        video.camera?.refreshTorch()
    }

    override fun mirrorChanged() {
        val source = video.camera ?: return
        // A front camera rebuilds its session for it: a short pause, like a switch.
        if (running) videoSwitchStartedUs = CaptureClock.nowUs()
        source.refreshMirror()
    }

    override fun imageChanged() {
        video.camera?.refreshImage()
    }

    override fun displayRotationChanged(rotation: Int) {
        video.displayRotation = rotation
        video.applyStreamRotation()
        checkStageForRotation()
    }

    override fun lockedRotationChanged(rotation: Int?) {
        video.lockedRotation = rotation
        video.applyStreamRotation()
        checkStageForRotation()
    }

    override fun focusSupport(lens: LensOption): FocusExposureSupport =
        inventory?.capabilities(lens.cameraId)?.focusSupport ?: FocusExposureSupport.NONE

    /**
     * Maps the preview-view point to the output frame with the preview's rotation and mirror (SWIRL-109).
     * SWIRL-403: a stage-drawn preview has the stream's turn (a pinned rotation wins, as in [PipelineVideo.applyStreamRotation]).
     */
    override fun focusChanged(fe: FocusExposure, newTap: Boolean) {
        val plan = selection.plan ?: return
        val front = plan.facing == Facing.FRONT
        val stageDrawn = video.stageDrawsPreview
        val mirrored = previewShownMirrored(Build.VERSION.SDK_INT, front, cameraControl.state.value.mirrorFrontPreview, stageDrawn)
        val rotation = if (stageDrawn) video.lockedRotation ?: video.displayRotation else video.displayRotation
        val (x, y) = sensorPoint(fe.x, fe.y, rotation, plan.sensorOrientation, front, mirrored)
        val sensor = fe.copy(x = x, y = y)
        // First the selection, then the source: a source that starts in between reads the selection itself.
        selection.focus = sensor
        val zoom = zoomSupport(Build.VERSION.SDK_INT, plan.zoomRatioRange, plan.maxDigitalZoom)
        val region = meteringRegion(plan.activeArrayWidth, plan.activeArrayHeight, plan.size, zoom.method, zoom.clamp(selection.zoom), x, y)
        val infinity = infinityFocusActive(cameraControl.state.value.infinityFocus, plan.focusSupport)
        Log.i(Camera2VideoSource.TAG, describeFocus(sensor, region, plan.focusSupport, infinity))
        video.camera?.setFocusExposure(sensor, newTap)
    }
}
