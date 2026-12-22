package com.streamwizard.irl.media.gl

import android.graphics.SurfaceTexture
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.view.Surface
import com.streamwizard.irl.media.camera.VideoSize

/**
 * The small camera's input of the GL stage (SWIRL-347): its own external texture and
 * SurfaceTexture, latched as soon as a frame comes ([latch], so its queue never backs up and the
 * stage always draws its newest picture). Its own sensor orientation and facing turn it like the
 * main input. [ready] once a latched frame was not black ([DARK_SKIP_MAX] checks at most): until
 * then no quad is drawn. GL thread only.
 */
internal class GlPipInput(
    /** The camera buffer size (for the centre crop). */
    val size: VideoSize,
    val sensorOrientation: Int,
    val frontFacing: Boolean,
    handler: Handler,
    onFrame: (GlPipInput) -> Unit,
) {
    val texture = newOesTexture()
    private val surfaceTexture = SurfaceTexture(texture).apply { setDefaultBufferSize(size.width, size.height) }
    val surface = Surface(surfaceTexture)
    val matrix = FloatArray(16)
    var ready = false
    var darkChecksLeft = DARK_SKIP_MAX
    private var released = false

    /** When the newest frame was latched, or this input was made, and the main frames drawn since ([pipInputStale]). */
    var lastFrameNs = System.nanoTime()
        private set
    var mainFramesSince = 0

    init {
        // A callback still queued after release must not touch the released texture.
        surfaceTexture.setOnFrameAvailableListener({ if (!released) onFrame(this) }, handler)
    }

    fun latch() {
        surfaceTexture.updateTexImage()
        surfaceTexture.getTransformMatrix(matrix)
        lastFrameNs = System.nanoTime()
        mainFramesSince = 0
    }

    /** Stop the small camera first: its frames still queued are dropped. */
    fun release() {
        released = true
        surfaceTexture.setOnFrameAvailableListener(null)
        surface.release()
        surfaceTexture.release()
        GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
    }
}

/** GL thread: a new external (camera) texture, linear and clamped. */
internal fun newOesTexture(): Int {
    val tex = IntArray(1)
    GLES20.glGenTextures(1, tex, 0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex[0])
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    return tex[0]
}
