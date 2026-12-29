package com.streamwizard.irl.media.gl

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Typeface
import android.opengl.GLES20
import android.os.Handler
import android.os.SystemClock
import android.util.Log
import com.streamwizard.irl.media.camera.VideoSize

/** The countdown's place in a frame of [size]: a square in the middle, [COUNTDOWN_SHARE] of the short side. */
internal fun countdownRect(size: VideoSize): PipRect {
    val side = minOf(size.width, size.height) * COUNTDOWN_SHARE
    val w = side / size.width / 2
    val h = side / size.height / 2
    return PipRect(0.5f - w, 0.5f - h, 0.5f + w, 0.5f + h)
}

private const val COUNTDOWN_SHARE = 0.4f

/** In place of the seconds: the photo is taken, one white flash that fades. */
const val VIEWER_FLASH = -1

/** How white the flash is [elapsedMs] after it began; 0: over. */
internal fun flashOpacity(elapsedMs: Long): Float = (FLASH_PEAK * (1f - elapsedMs.toFloat() / FLASH_MS)).coerceIn(0f, FLASH_PEAK)

internal const val FLASH_MS = 350
internal const val FLASH_PEAK = 0.8f

/**
 * The seconds before a photo and its flash, over the stream's picture; GL thread only. Painted once
 * per number, and once for the flash: its fade is the draw's opacity.
 * A fault only leaves the countdown out, logged once until it is over; never the stage's fault.
 */
internal class GlCountdownSlot(private val handler: Handler) {
    private var input: GlOverlayInput? = null
    private var painted = 0
    private var flashFromMs = 0L
    private var failed = false

    /** [seconds] over the frame of [size]; 0: gone from this frame on; [VIEWER_FLASH]: the flash. Leaves no GL error behind. */
    fun draw(seconds: Int, quads: GlQuadDrawer, size: VideoSize) {
        if (seconds == 0) return off()
        // The flash has a place of its own.
        if (painted != 0 && (painted == VIEWER_FLASH) != (seconds == VIEWER_FLASH)) off()
        if (failed) return
        try {
            val it = input ?: (if (seconds == VIEWER_FLASH) createFlash() else create(size)).also { made -> input = made }
            if (painted != seconds) paint(it, seconds)
            when {
                !it.ready -> Unit
                seconds == VIEWER_FLASH -> drawFlash(it, quads, size)
                else -> it.draw(quads, size)
            }
            val e = GLES20.glGetError()
            check(e == GLES20.GL_NO_ERROR) { "draw 0x${Integer.toHexString(e)}" }
        } catch (e: Exception) {
            Log.w(TAG, "photo countdown not in the stream", e)
            off()
            failed = true
            drainGlErrors()
        }
    }

    fun off() {
        failed = false
        painted = 0
        flashFromMs = 0L
        val it = input ?: return
        input = null
        runCatching {
            it.release()
            it.surface.release()
        }
        drainGlErrors()
    }

    private fun create(size: VideoSize): GlOverlayInput {
        val side = (minOf(size.width, size.height) * COUNTDOWN_SHARE).toInt().coerceAtLeast(1)
        return newInput(VideoSize(side, side), countdownRect(size))
    }

    private fun createFlash(): GlOverlayInput = newInput(VideoSize(16, 16), PipRect(0f, 0f, 1f, 1f))

    private fun newInput(size: VideoSize, place: PipRect) = GlOverlayInput(size, pipQuad(place), handler) {
        runCatching { it.latch() }.onFailure { e -> Log.w(TAG, "photo countdown not latched", e) }
        drainGlErrors()
    }

    private fun drawFlash(input: GlOverlayInput, quads: GlQuadDrawer, size: VideoSize) {
        val now = SystemClock.elapsedRealtime()
        if (flashFromMs == 0L) flashFromMs = now
        val opacity = flashOpacity(now - flashFromMs)
        if (opacity <= 0f) return
        // A mask bigger than the frame: only its opacity counts.
        val w = size.width.toFloat()
        val h = size.height.toFloat()
        quads.draw(input.texture, input.matrix, input.quad, size, PipMask(w / 2, h / 2, w, h, cos = 1f, sin = 0f, radius = 0f, border = 0f, argb = 0L, opacity = opacity))
    }

    private fun paint(input: GlOverlayInput, seconds: Int) {
        painted = seconds
        val canvas = input.surface.lockCanvas(null)
        try {
            if (seconds == VIEWER_FLASH) canvas.drawColor(Color.WHITE) else paintCountdown(canvas, seconds)
        } finally {
            input.surface.unlockCanvasAndPost(canvas)
        }
    }

    private fun drainGlErrors() = repeat(8) { if (GLES20.glGetError() == GLES20.GL_NO_ERROR) return }

    private companion object {
        const val TAG = "SwirlCountdown"
    }
}

/** A white number on a dark round plate, readable on any picture. */
internal fun paintCountdown(canvas: Canvas, seconds: Int) {
    canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
    val c = canvas.width / 2f
    canvas.drawCircle(c, c, c, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x99000000.toInt() })
    val number = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = canvas.width * 0.6f
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
    }
    canvas.drawText(seconds.toString(), c, c - (number.ascent() + number.descent()) / 2, number)
}
