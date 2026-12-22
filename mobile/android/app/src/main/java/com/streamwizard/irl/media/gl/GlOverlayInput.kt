package com.streamwizard.irl.media.gl

import android.graphics.SurfaceTexture
import android.opengl.GLES20
import android.os.Handler
import android.view.Surface
import com.streamwizard.irl.media.camera.VideoSize

/**
 * The web overlay's input of the GL stage (SWIRL-358): its own external texture and SurfaceTexture
 * at the page's [size] in pixels; the web side software-draws into [surface]. Latched as soon as a
 * frame comes ([latch]), so the stage always draws the newest page picture and the main camera's
 * frames alone set the timing. [ready] after the first latched frame. [quad]: where it sits in the
 * output ([overlayFitRect]). GL thread only.
 */
internal class GlOverlayInput(size: VideoSize, val quad: FloatArray, handler: Handler, onFrame: (GlOverlayInput) -> Unit) {
    val texture = newOesTexture()
    private val surfaceTexture: SurfaceTexture
    val surface: Surface

    init {
        // A failed set-up must not leave the texture behind (SWIRL-379: the cover card retries per cover).
        var st: SurfaceTexture? = null
        try {
            st = SurfaceTexture(texture).apply { setDefaultBufferSize(size.width, size.height) }
            surface = Surface(st)
        } catch (e: Throwable) {
            st?.release()
            GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
            throw e
        }
        surfaceTexture = st
    }

    // Used as is, not through streamTextureMatrix: a canvas producer sets no buffer transform, and
    // the matrix's flipV maps v = 1 (pipQuad's top) to the canvas's first row, so the page is upright, unmirrored.
    val matrix = FloatArray(16)
    var ready = false
        private set
    private var released = false

    init {
        // A callback still queued after release must not touch the released texture.
        surfaceTexture.setOnFrameAvailableListener({ if (!released) onFrame(this) }, handler)
    }

    fun latch() {
        surfaceTexture.updateTexImage()
        surfaceTexture.getTransformMatrix(matrix)
        ready = true
    }

    /**
     * Over the picture drawn so far, blended for the page's premultiplied alpha (a software
     * canvas is premultiplied). Blending is on for this quad only.
     */
    fun draw(quads: GlQuadDrawer, size: VideoSize) {
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        try {
            quads.draw(texture, matrix, quad, size)
        } finally {
            GLES20.glDisable(GLES20.GL_BLEND)
        }
    }

    /**
     * The texture side only. [surface] belongs to whoever it was handed to (the web side releases
     * it on the main thread): released here, a canvas the main thread holds locked could not be posted.
     */
    fun release() {
        released = true
        surfaceTexture.setOnFrameAvailableListener(null)
        surfaceTexture.release()
        GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
    }
}
