package com.streamwizard.irl.media.gl

import android.opengl.GLES20
import android.util.Log
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.GlRotateStage.Companion.FULL_QUAD
import com.streamwizard.irl.media.gl.GlRotateStage.Companion.TAG
import java.nio.ByteBuffer
import java.nio.ByteOrder

// The PiP and web overlay inputs' GL-thread handling and the black check of [GlRotateStage]
// (move-only split, K3).

internal fun GlRotateStage.releasePip() {
    pip?.release()
    pip = null
    droppedPip?.release()
    droppedPip = null
}

/**
 * GL thread: latches the small camera's newest frame at once; the next main frame draws it.
 * Until it is ready, each frame is drawn alone and checked for black (the main draw covers it
 * again). A failure here drops only the small input, never the stage.
 */
internal fun GlRotateStage.onPipFrame(input: GlPipInput) {
    if (input !== pip) return
    try {
        input.latch()
        if (released || failed || input.ready) return
        input.darkChecksLeft--
        quads.draw(input.texture, streamTextureMatrix(input.matrix, pipDegrees(input)), FULL_QUAD, viewport)
        val dark = runCatching { drawnFrameIsDark() }.getOrDefault(false)
        if (!dark || input.darkChecksLeft <= 0) input.ready = true
    } catch (e: Exception) {
        Log.w(TAG, "PiP input failed, drawing the main camera alone", e)
        // Its error must not fail the next main draw's check (and with it the stream).
        clearGlErrors()
        dropPip(input, "GL: ${e.message}")
    }
}

/** GL thread: the small input is no longer drawn; the pipeline turns PiP off ([onPipError]). */
internal fun GlRotateStage.dropPip(input: GlPipInput, message: String) {
    // Not released yet: its camera still writes into it until removePipInput, after its stop.
    droppedPip = input
    pip = null
    onPipError?.invoke(message)
}

/** GL thread: latches the page's newest picture at once; the next main frame draws it. */
internal fun GlRotateStage.onOverlayFrame(input: GlOverlayInput) {
    if (input !== overlay) return
    // An error flag another input's latch left (onPipFrame of a ready input reads none) is not the page's.
    clearGlErrors()
    try {
        input.latch()
        val e = GLES20.glGetError()
        check(e == GLES20.GL_NO_ERROR) { "latch 0x${Integer.toHexString(e)}" }
    } catch (e: Exception) {
        dropOverlay(input, "GL: ${e.message}")
    }
}

/** GL thread: the page over the picture just composed. A failure drops the overlay only. */
internal fun GlRotateStage.drawOverlay(input: GlOverlayInput, size: VideoSize) {
    if (input !== overlay) return
    try {
        input.draw(quads, size)
        val e = GLES20.glGetError()
        check(e == GLES20.GL_NO_ERROR) { "draw 0x${Integer.toHexString(e)}" }
    } catch (e: Exception) {
        dropOverlay(input, "GL: ${e.message}")
    }
}

internal fun GlRotateStage.dropOverlay(input: GlOverlayInput, message: String) {
    Log.w(TAG, "stream overlay dropped ($message); the stream goes on without it")
    // Its error must not fail the next main draw's check (and with it the stream).
    clearGlErrors()
    if (input === overlay) releaseOverlay()
    onOverlayError?.invoke(message)
}

internal fun GlRotateStage.releaseOverlay() {
    overlay?.release()
    overlay = null
}

/**
 * Three rows (at 1/4, 1/2 and 3/4 of the height) of the frame just drawn, before the swap:
 * all dark ([isDarkFrame]). A read error counts as a picture, and is cleared so the next
 * draw's error check does not see it.
 */
internal fun GlRotateStage.drawnFrameIsDark(): Boolean {
    val row = darkRow?.takeIf { it.capacity() == viewport.width * 4 }
        ?: ByteBuffer.allocateDirect(viewport.width * 4).order(ByteOrder.nativeOrder()).also { darkRow = it }
    for (quarter in 1..3) {
        row.clear()
        GLES20.glReadPixels(0, viewport.height * quarter / 4, viewport.width, 1, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, row)
        if (GLES20.glGetError() != GLES20.GL_NO_ERROR || !isDarkFrame(row)) return false
    }
    return true
}
