package com.streamwizard.irl.media.gl

import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.view.Surface
import com.streamwizard.irl.media.camera.VideoSize

/**
 * The live preview as a second EGL window of the GL stage (SWIRL-347): while PiP runs the preview
 * shows the mixed picture. Swap interval 0, so a preview that is not drawn on screen drops frames
 * instead of blocking the stage (and the stream) in its swap. GL thread only.
 */
internal class GlPreviewOutput(private val display: EGLDisplay, config: EGLConfig, surface: Surface) {
    val egl: EGLSurface = EGL14.eglCreateWindowSurface(display, config, surface, intArrayOf(EGL14.EGL_NONE), 0)

    init {
        check(egl != EGL14.EGL_NO_SURFACE) { "preview eglCreateWindowSurface 0x${Integer.toHexString(EGL14.eglGetError())}" }
    }

    /** Read each frame: the preview's buffer size can change with its view. */
    fun size(): VideoSize {
        val w = IntArray(1)
        val h = IntArray(1)
        EGL14.eglQuerySurface(display, egl, EGL14.EGL_WIDTH, w, 0)
        EGL14.eglQuerySurface(display, egl, EGL14.EGL_HEIGHT, h, 0)
        return VideoSize(w[0], h[0])
    }

    fun release() {
        EGL14.eglDestroySurface(display, egl)
    }
}
