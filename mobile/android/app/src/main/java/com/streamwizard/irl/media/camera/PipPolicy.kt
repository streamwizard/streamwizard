package com.streamwizard.irl.media.camera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.Build

/** The back (timing, main) and front camera ids that may stream together (SWIRL-347). */
data class PipPair(val backId: String, val frontId: String)

/** Picture-in-picture on this phone: a [pair], or why not ([reason]). */
data class PipAvailability(val pair: PipPair?, val reason: String?) {
    companion object {
        const val NO_PAIR = "This phone can't use two cameras at once"
        val CHECKING = PipAvailability(null, "Checking the cameras")

        /** Reads `getConcurrentCameraIds` and each camera's facing (cheap: no full inventory). */
        fun read(context: Context): PipAvailability {
            if (Build.VERSION.SDK_INT < 30) return choosePipPair(null, emptyList())
            val manager = context.getSystemService(CameraManager::class.java) ?: return choosePipPair(null, emptyList())
            val pairs = runCatching { manager.concurrentCameraIds.map { it.toList() } }.getOrNull()
            val cameras = runCatching { manager.cameraIdList.toList() }.getOrDefault(emptyList()).mapNotNull { id ->
                runCatching {
                    val facing = when (manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)) {
                        CameraCharacteristics.LENS_FACING_FRONT -> Facing.FRONT
                        CameraCharacteristics.LENS_FACING_BACK -> Facing.BACK
                        else -> Facing.EXTERNAL
                    }
                    id to facing
                }.getOrNull()
            }
            return choosePipPair(pairs, cameras)
        }
    }
}

/**
 * The pair for picture-in-picture from the concurrent id sets ([pairs], null below API 30) and
 * the cameras in `getCameraIdList` order with their facing: a set holding the first back camera
 * (the main one the stream starts on) and a front camera, the first front camera preferred.
 */
fun choosePipPair(pairs: List<List<String>>?, cameras: List<Pair<String, Facing>>): PipAvailability {
    if (pairs.isNullOrEmpty()) return PipAvailability(null, PipAvailability.NO_PAIR)
    val back = cameras.firstOrNull { it.second == Facing.BACK }?.first ?: return PipAvailability(null, PipAvailability.NO_PAIR)
    val fronts = cameras.filter { it.second == Facing.FRONT }.map { it.first }
    val front = fronts.firstOrNull { f -> pairs.any { back in it && f in it } }
        ?: return PipAvailability(null, PipAvailability.NO_PAIR)
    return PipAvailability(PipPair(back, front), null)
}

/** The small camera's size: 720p or the nearest 16:9 below it. */
val PIP_TARGET_SIZE = VideoSize(1280, 720)

/** Two cameras together are only guaranteed at 30 fps. */
const val PIP_MAX_FPS = 30

/**
 * Why the stream's format rules PiP out (null: it does not). Concurrent cameras are only
 * guaranteed at 30 fps and modest sizes; a main session at more can fail and take the stream down.
 */
fun pipFormatReason(fps: Int, size: VideoSize): String? = when {
    fps > PIP_MAX_FPS -> "Picture-in-picture needs 30 fps"
    size.area > TARGET_SIZE.area -> "Picture-in-picture needs 1080p or less"
    else -> null
}
