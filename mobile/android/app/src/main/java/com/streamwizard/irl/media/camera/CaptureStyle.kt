package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraDevice

/**
 * How a camera session is set up (SWIRL-347). With PiP the two cameras run in the plainest way the
 * concurrent guarantee covers: the S24 Ultra's camera provider aborted (SIGABRT, both cameras gone)
 * on the main camera's VIDEO_RECORD stream intent while a second camera ran. So with PiP: a
 * preview template, no stream use case, no session parameters and no stabilisation / noise reduction settings.
 */
data class CaptureStyle(
    val template: Int,
    val streamUseCase: Boolean,
    val sessionParameters: Boolean,
    val processing: Boolean,
    /** SWIRL-475 debug switches (all off unless set in Developer settings): ask for `VIDEO_CALL` instead of `VIDEO_RECORD`. */
    val videoCall: Boolean = false,
    /** Samsung `liveHdrMode` 0 ([applyPowerRequest]). */
    val liveHdrOff: Boolean = false,
    /** Every output on this physical camera of the logical one (`setPhysicalCameraId`). */
    val physicalId: String? = null,
) {
    override fun toString() =
        "template ${if (template == CameraDevice.TEMPLATE_RECORD) "RECORD" else "PREVIEW"}, use case ${if (!streamUseCase) "DEFAULT" else if (videoCall) "VIDEO_CALL" else "VIDEO_RECORD"}, " +
            "session parameters $sessionParameters, stabilisation/NR $processing" +
            (if (liveHdrOff) ", live HDR off" else "") + (physicalId?.let { ", physical $it" } ?: "")

    companion object {
        /** Without PiP: what the app always did. */
        val NORMAL = CaptureStyle(CameraDevice.TEMPLATE_RECORD, streamUseCase = true, sessionParameters = true, processing = true)
        val PIP = CaptureStyle(CameraDevice.TEMPLATE_PREVIEW, streamUseCase = false, sessionParameters = false, processing = false)

        /**
         * With PiP always [PIP] (SWIRL-347), also without PiP under the SWIRL-357 spike switch [PipTry.PLAIN]. Else [NORMAL] with the camera power test switches
         * (SWIRL-475); default [power]: exactly [NORMAL]. [physicalId]: switch 6, already resolved.
         */
        fun of(pip: Boolean, power: CameraPower = CameraPower(), physicalId: String? = null) = if (pip || power.pipTry == PipTry.PLAIN) {
            PIP
        } else {
            NORMAL.copy(
                template = if (power.captureStyle == PowerCaptureStyle.PREVIEW) CameraDevice.TEMPLATE_PREVIEW else CameraDevice.TEMPLATE_RECORD,
                streamUseCase = power.captureStyle != PowerCaptureStyle.PREVIEW,
                videoCall = power.captureStyle == PowerCaptureStyle.VIDEO_CALL,
                liveHdrOff = power.liveHdrOff,
                physicalId = physicalId,
            )
        }
    }
}
