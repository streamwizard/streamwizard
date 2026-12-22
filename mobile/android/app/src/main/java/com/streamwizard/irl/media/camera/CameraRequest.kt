package com.streamwizard.irl.media.camera

import android.graphics.Rect
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.MeteringRectangle
import android.os.Build
import android.util.Range
import android.view.Surface

/**
 * The repeating request for [plan], built again for every camera (SWIRL-107): its fps range, its
 * EIS/OIS/noise reduction ([applyProcessing], SWIRL-112) and AF, plus the zoom ([applyZoom]), torch ([applyTorch], SWIRL-111),
 * white balance / anti-flicker ([applyImage], SWIRL-110) and focus/exposure ([applyFocusExposure], SWIRL-109). Each camera
 * setting adds its own `apply…` step here,
 * so [Camera2VideoSource] only repeats the request when one changes.
 */
internal fun buildCaptureRequest(
    camera: CameraDevice,
    targets: List<Surface>,
    plan: CameraPlan,
    zoomRatio: Float,
    image: CameraUiState,
    focus: FocusExposure = FocusExposure(),
    afTrigger: Int? = null,
    style: CaptureStyle = CaptureStyle.NORMAL,
): CaptureRequest =
    camera.createCaptureRequest(style.template).apply {
        targets.forEach(::addTarget)
        set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
        plan.fpsRange?.let { set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(it.lower, it.upper)) }
        if (style.processing) applyProcessing(this, plan.processing, image.processing)
        if (plan.continuousVideoAf) {
            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
        }
        applyZoom(this, plan, zoomRatio)
        applyTorch(this, plan, image.torch)
        applyImage(image.whiteBalance, image.antiFlicker, plan)
        applyFocusExposure(this, plan, zoomRatio, focus, afTrigger, infinityFocusActive(image.infinityFocus, plan.focusSupport))
        applyPowerRequest(this, style)
    }.build()

/**
 * Zoom (SWIRL-108): `CONTROL_ZOOM_RATIO` where the camera has a zoom ratio range (API 30+),
 * else a centred `SCALER_CROP_REGION` up to the maximum digital zoom. Only request fields:
 * a change is a new repeating request, never a new session.
 */
private fun applyZoom(builder: CaptureRequest.Builder, plan: CameraPlan, zoomRatio: Float) {
    val support = plan.zoomSupport(Build.VERSION.SDK_INT)
    val zoom = support.clamp(zoomRatio)
    when (support.method) {
        ZoomMethod.RATIO -> if (Build.VERSION.SDK_INT >= 30) builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoom)
        ZoomMethod.CROP -> if (zoom > 1f && plan.activeArrayWidth > 0 && plan.activeArrayHeight > 0) {
            val crop = cropRegion(plan.activeArrayWidth, plan.activeArrayHeight, zoom)
            builder.set(CaptureRequest.SCALER_CROP_REGION, Rect(crop.left, crop.top, crop.right, crop.bottom))
        }
        ZoomMethod.NONE -> Unit
    }
}

/**
 * Focus/exposure (SWIRL-109). Every mode: the EV compensation, AE lock only in LOCKED. POINT and
 * LOCKED: AF/AE regions at the point ([meteringRegion], follows the zoom) and AF `AUTO` (a scan
 * at the point that then holds) where the camera has it ([CameraPlan.afPointUsable]); else only AE meters there.
 * [afTrigger] only in a one-shot capture, never in the repeating request.
 * [infinity] (SWIRL-436): AF `OFF` at focus distance 0 (infinity), no AF region or trigger; a tap only meters.
 */
private fun applyFocusExposure(
    builder: CaptureRequest.Builder,
    plan: CameraPlan,
    zoomRatio: Float,
    fe: FocusExposure,
    afTrigger: Int?,
    infinity: Boolean,
) {
    val support = plan.focusSupport
    if (support.canEv) builder.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, support.clampEv(fe.evIndex))
    // shortcut: some HALs ignore an EV change while AE is locked; unlock briefly if the S24 test shows that.
    if (support.aeLockAvailable) builder.set(CaptureRequest.CONTROL_AE_LOCK, fe.mode == FocusMode.LOCKED)
    if (infinity) {
        builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF)
        builder.set(CaptureRequest.LENS_FOCUS_DISTANCE, 0f)
    }
    if (fe.mode == FocusMode.AUTO) {
        if (support.afAuto && !infinity) afTrigger?.let { builder.set(CaptureRequest.CONTROL_AF_TRIGGER, it) }
        return
    }
    val zoom = plan.zoomSupport(Build.VERSION.SDK_INT)
    val r = meteringRegion(plan.activeArrayWidth, plan.activeArrayHeight, plan.size, zoom.method, zoom.clamp(zoomRatio), fe.x, fe.y)
    val regions = r?.let { arrayOf(MeteringRectangle(Rect(it.left, it.top, it.right, it.bottom), METERING_WEIGHT)) }
    // AF scans at the point only with an AF region; else it stays continuous and the tap only meters.
    if (regions != null && support.afPoint && !infinity) {
        builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
        builder.set(CaptureRequest.CONTROL_AF_REGIONS, regions)
        afTrigger?.let { builder.set(CaptureRequest.CONTROL_AF_TRIGGER, it) }
    }
    if (regions != null && support.maxAeRegions > 0) builder.set(CaptureRequest.CONTROL_AE_REGIONS, regions)
}
