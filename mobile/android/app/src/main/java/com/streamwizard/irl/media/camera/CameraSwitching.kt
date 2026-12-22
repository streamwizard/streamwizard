package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource

/** What a lens change does to the running camera (SWIRL-107), chosen by [planSwitch]. */
sealed interface SwitchAction {
    /** Nothing runs: [plan] is what the next start uses. */
    data class Idle(val plan: CameraPlan) : SwitchAction

    /** Same camera id (a lens of a logical multi-camera, or a zoom): a new zoom, no session restart. */
    data class Zoom(val ratio: Float) : SwitchAction

    /**
     * Another camera id at the running encoder's size (or at the camera's own size when no
     * encoder runs). With [newEncoder] (an encoder runs): through the GL stage the encoder keeps
     * running and only the camera changes ([keepsEncoder], SWIRL-293); without the stage the
     * camera and the video encoder are restarted: a new MediaCodec and input surface at the same
     * size and the current bitrate, opening with CONFIG + keyframe. A hardware encoder must not
     * see buffers of a second camera: on the S24 Ultra the two cameras deliver buffers of
     * different vendor formats and `c2.qti.hevc.encoder` keeps the format of the first one, so it
     * encoded green noise for the other camera. Without an encoder (preview only) the camera is
     * closed and the new one opened on the same preview surface. Audio, the sender and the
     * session keep running either way.
     */
    data class Reopen(val plan: CameraPlan, val newEncoder: Boolean) : SwitchAction

    /**
     * Another camera id without the encoder's size: camera and video encoder are restarted at
     * [CameraPlan.size] (the nearest size the camera offers). Audio and the sender keep running.
     */
    data class Rebuild(val plan: CameraPlan, val fromSize: VideoSize) : SwitchAction

    /** The lens cannot be used (no video outputs, camera not ready). */
    data class Unavailable(val reason: String) : SwitchAction
}

/**
 * How to move to [target] (SWIRL-107). [running]: the camera is open; [activeCameraId] the id it
 * runs; [encoderSize] the running encoder's size (null without an encoder, e.g. preview only);
 * [caps] the target camera's capabilities; [zoom] the zoom to use on it (SWIRL-108); [fps] and
 * [size] what the stream asks for (SWIRL-117).
 */
fun planSwitch(
    running: Boolean,
    activeCameraId: String?,
    encoderSize: VideoSize?,
    target: LensOption,
    caps: CameraCapabilities,
    fps: Int = 30,
    size: VideoSize = TARGET_SIZE,
    zoom: Float = target.zoomRatio,
): SwitchAction {
    if (!running) return planCapture(caps, fps, size)?.let { SwitchAction.Idle(it) } ?: noVideo(target)
    if (target.cameraId == activeCameraId) return SwitchAction.Zoom(zoom)
    if (encoderSize == null) return planCapture(caps, fps, size)?.let { SwitchAction.Reopen(it, newEncoder = false) } ?: noVideo(target)
    val plan = planCapture(caps, fps, target = encoderSize) ?: return noVideo(target)
    return if (plan.size == encoderSize) SwitchAction.Reopen(plan, newEncoder = true) else SwitchAction.Rebuild(plan, encoderSize)
}

/**
 * Whether carrying out this switch makes a new video encoder (SWIRL-107): every move to another
 * camera id while an encoder runs ([SwitchAction.Reopen.newEncoder], [SwitchAction.Rebuild]).
 * A zoom (a lens of the same logical camera) keeps the encoder: the buffers come from the same
 * camera stream.
 */
val SwitchAction.recreatesEncoder: Boolean
    get() = when (this) {
        is SwitchAction.Reopen -> newEncoder
        is SwitchAction.Rebuild -> true
        is SwitchAction.Zoom, is SwitchAction.Idle, is SwitchAction.Unavailable -> false
    }

/**
 * SWIRL-293: whether a switch that [recreatesEncoder] can keep the running encoder instead
 * (no black frames and no bitrate dip from a new encoder). Needs: the camera feeds the encoder
 * through the GL stage ([throughGlStage]; the encoder then only sees the stage's buffers, never
 * a camera's, so the S24's green picture cannot happen), the encoder's size
 * ([SwitchAction.Reopen]; a [SwitchAction.Rebuild] changes it), the encoder's frame rate
 * ([encoderFps], the running one's; a new encoder for the new camera at the stream's
 * [streamFps] would get another rate, e.g. 30 for a lens without 60, and a kept 60 fps encoder
 * would double its GOP and miss its rate control), and the same pts clock: every
 * camera on BOOTTIME on API 33+ (`TIMESTAMP_BASE_REALTIME`), below that only when both cameras
 * report the same timestamp source ([from]: the running camera's).
 */
fun SwitchAction.keepsEncoder(throughGlStage: Boolean, sdk: Int, from: SensorTimestampSource?, streamFps: Int, encoderFps: Int?): Boolean =
    this is SwitchAction.Reopen && newEncoder && throughGlStage && plan.encoderFps(streamFps) == encoderFps &&
        (sdk >= 33 || plan.timestampSource == from)

private fun noVideo(target: LensOption) = SwitchAction.Unavailable("camera ${target.cameraId} offers no video size")

/**
 * What the screen says about a switch, when anything is worth saying: the nearest mode a camera
 * without 1080p30 got (SWIRL-107), or why a lens is not available. Null for an ordinary switch.
 */
fun describeSwitch(action: SwitchAction, target: LensOption, fps: Int = 30, size: VideoSize = TARGET_SIZE): String? {
    val plan = when (action) {
        is SwitchAction.Unavailable -> return "${target.facing.label} ${target.label} not available: ${action.reason}"
        is SwitchAction.Zoom -> return null
        is SwitchAction.Idle -> action.plan
        is SwitchAction.Reopen -> action.plan
        is SwitchAction.Rebuild -> action.plan
    }
    val notes = buildList {
        if (action is SwitchAction.Rebuild) add("no ${action.fromSize}, encoder restarted at ${plan.size}")
        else if (plan.size != size) add("${plan.size} (nearest to $size)")
        val range = plan.fpsRange
        if (range == null) add("camera default fps") else if (range != FpsRange(fps, fps)) add("fps $range (nearest to $fps)")
    }
    return if (notes.isEmpty()) null else "${target.facing.label} ${target.label}: ${notes.joinToString(", ")}"
}
