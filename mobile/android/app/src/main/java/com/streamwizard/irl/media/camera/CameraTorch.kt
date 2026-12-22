package com.streamwizard.irl.media.camera

import android.hardware.camera2.CaptureRequest

/** Torch (SWIRL-111): only a back camera with a flash unit offers it. */
fun torchSupported(facing: Facing, hasFlash: Boolean): Boolean = facing == Facing.BACK && hasFlash

/**
 * `FLASH_MODE_TORCH` while [on], else `FLASH_MODE_OFF`, on a camera that supports a torch. Only a
 * request field, so a change is a new repeating request and never a session restart. Needs
 * `CONTROL_AE_MODE` ON or OFF (TEMPLATE_RECORD's default); an auto-flash AE mode would override it.
 */
internal fun applyTorch(builder: CaptureRequest.Builder, plan: CameraPlan, on: Boolean) {
    if (!torchSupported(plan.facing, plan.hasFlash)) return
    builder.set(CaptureRequest.FLASH_MODE, if (on) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF)
}
