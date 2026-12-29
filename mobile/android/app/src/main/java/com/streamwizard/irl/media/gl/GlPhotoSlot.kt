package com.streamwizard.irl.media.gl

import android.opengl.GLES20
import android.util.Log
import com.streamwizard.irl.media.camera.VideoSize
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred

/** RGBA pixels as OpenGL gives them: the bottom row first. */
class GlPicture(val pixels: ByteBuffer, val size: VideoSize)

/**
 * A photo of the cameras' picture: the next frame is copied before the web overlays and the
 * countdown go over it. One frame takes a few ms longer; the stream itself doesn't change.
 */
internal class GlPhotoSlot {
    private class Wanted(val pixels: ByteBuffer, val size: VideoSize) {
        val picture = CompletableDeferred<GlPicture?>()
    }

    private val wanted = AtomicReference<Wanted?>()

    /** The next frame without a cover; null: it couldn't be copied. Suspends until there is one: use a timeout. */
    suspend fun next(size: VideoSize): GlPicture? {
        // Made here, not on the GL thread: it is 8 MB for Full HD.
        val mine = Wanted(ByteBuffer.allocateDirect(size.width * size.height * 4).order(ByteOrder.nativeOrder()), size)
        wanted.getAndSet(mine)?.picture?.complete(null)
        try {
            return mine.picture.await()
        } finally {
            wanted.compareAndSet(mine, null)
        }
    }

    /** GL thread, with only the cameras drawn. A fault costs the photo, never the frame. */
    fun read(size: VideoSize) {
        val it = wanted.getAndSet(null) ?: return
        if (it.size != size) {
            it.picture.complete(null)
            return
        }
        GLES20.glReadPixels(0, 0, size.width, size.height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, it.pixels)
        val error = GLES20.glGetError()
        if (error != GLES20.GL_NO_ERROR) Log.w("SwirlGl", "photo not read 0x${Integer.toHexString(error)}")
        it.picture.complete(if (error == GLES20.GL_NO_ERROR) GlPicture(it.pixels, size) else null)
    }
}
