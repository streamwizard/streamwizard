package com.streamwizard.irl.media

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import com.streamwizard.irl.media.gl.GlPicture
import com.streamwizard.irl.media.recording.KeyframeGrab
import com.streamwizard.irl.media.recording.KeyframeJpeg
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** A picture that was taken; [bitmap] does the slow part (up to some 100 ms): on a worker thread. */
class TakenPicture(val bitmap: () -> Bitmap?)

/**
 * The cameras' picture from now on, upright and as large as the stream, without the web overlays
 * and the countdown; null: none came in time, or a cover is on. The camera and the encoder go on
 * as they were. Where the camera writes straight into the encoder nothing is ever drawn over it,
 * so there the encoder's next whole picture is the same thing.
 */
suspend fun CameraEncodePipeline.takePicture(): TakenPicture? = withTimeoutOrNull(PICTURE_TIMEOUT_MS) {
    val stage = video.glStage
    if (stage != null) {
        withContext(Dispatchers.Default) { stage.photos.next(stage.viewport) }?.let { TakenPicture { bitmapOf(it) } }
    } else {
        val (config, key) = nextKeyframe()
        val size = snapshot().encoder?.settings
        TakenPicture {
            KeyframeJpeg.encode(config, key, size?.width ?: 1920, size?.height ?: 1080, quality = 95)?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        }
    }
}

private suspend fun CameraEncodePipeline.nextKeyframe(): Pair<EncodedFrame, EncodedFrame> = suspendCancellableCoroutine { waiting ->
    lateinit var grab: KeyframeGrab
    grab = KeyframeGrab { config, key ->
        removeSink(grab)
        waiting.resume(config to key)
    }
    waiting.invokeOnCancellation { if (grab.cancel()) removeSink(grab) }
    addSink(grab)
    requestKeyframe()
}

private fun bitmapOf(picture: GlPicture): Bitmap {
    val (w, h) = picture.size
    val upsideDown = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    picture.pixels.rewind()
    upsideDown.copyPixelsFromBuffer(picture.pixels)
    // The encoder ignores what is see-through; so must the photo.
    upsideDown.setHasAlpha(false)
    return Bitmap.createBitmap(upsideDown, 0, 0, w, h, Matrix().apply { postScale(1f, -1f) }, false).also { if (it !== upsideDown) upsideDown.recycle() }
}

private const val PICTURE_TIMEOUT_MS = 3_000L
