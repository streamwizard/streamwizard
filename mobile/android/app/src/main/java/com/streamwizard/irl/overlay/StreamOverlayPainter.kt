package com.streamwizard.irl.overlay

import android.graphics.Color
import android.graphics.PorterDuff
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters

/**
 * Paints the stream overlays' pages (SWIRL-358, SWIRL-464) into the GL stage's one overlay input
 * ([surface]) at a constant [FPS]: one software canvas per frame, cleared to transparent, then
 * each page of [pages] in list order (the last on top), at its placement
 * ([StreamOverlayWeb.drawInto], SWIRL-65). A page with nothing to show (loading, crashed) is left out of
 * the frame, so its old picture never stays. Main thread only.
 */
internal class StreamOverlayPainter(
    private val pages: () -> List<StreamOverlayWeb>,
    /** SWIRL-476 test switch, read at each start: skip frames in which no page asked for a redraw. */
    private val repaintOnChange: () -> Boolean = { false },
) {
    /** The GL stage's overlay input, or null; owned (released) by the caller. Its texture side may go at any time. */
    var surface: Surface? = null
        set(value) {
            field = value
            failed = false
            forcePaint = true
        }

    // Own handler: stop() removes exactly what this painter posted.
    private val handler = Handler(Looper.getMainLooper())
    private var running = false
    private var failed = false

    // SWIRL-476 repaint-on-change: on for this run, the next frame must paint, the pages painted last, frames skipped since.
    private var onChange = false
    private var forcePaint = true
    private var lastPages: List<StreamOverlayWeb> = emptyList()
    private var skipped = 0

    // Frame n is due at startMs + n * 1000 / FPS: timed from the ticks' start, so the draw time does not slow the rate.
    private var startMs = 0L
    private var frames = 0L
    private val tick = object : Runnable {
        override fun run() {
            draw()
            frames++
            val now = SystemClock.uptimeMillis()
            var at = startMs + frames * 1_000L / FPS
            if (at <= now) {
                // Behind (a long draw or a busy main thread): no burst to catch up.
                startMs = now
                frames = 0
                at = now + 1_000L / FPS
            }
            handler.postAtTime(this, at)
        }
    }

    /** Ticks while [on]: the owner turns it on with a surface and at least one page. */
    fun setRunning(on: Boolean) {
        if (on == running) return
        running = on
        handler.removeCallbacksAndMessages(null)
        if (!on) return
        startMs = SystemClock.uptimeMillis()
        frames = 0
        onChange = repaintOnChange()
        forcePaint = true
        handler.post(tick)
    }

    private fun draw() {
        val s = surface ?: return
        if (!s.isValid) return
        val list = pages()
        // No canvas, no buffer: the GL stage keeps drawing the last overlay texture.
        if (onChange && !mustPaint(list)) {
            PipePowerCounters.add(PipeCount.OVERLAY_SKIPS, list.size.toLong())
            return
        }
        PipePowerCounters.add(PipeCount.OVERLAY_REPAINTS, list.size.toLong())
        // The GL thread may release [s] meanwhile: a failure skips the frame.
        runCatching {
            // Software canvas on purpose (see [StreamOverlayWeb]).
            val canvas = s.lockCanvas(null)
            try {
                canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
                for (page in list) page.drawInto(canvas)
            } finally {
                s.unlockCanvasAndPost(canvas)
            }
        }.onFailure {
            if (!failed) Log.w(TAG, "stream overlay draw failed (${it.javaClass.simpleName})")
            failed = true
            forcePaint = true
        }
    }

    /**
     * Repaint-on-change: paint when a page invalidated (each page's flag taken before the draw, so
     * one raised while drawing paints the next frame), the page list or surface changed, or once a
     * second anyway (a missed invalidation never freezes a page for longer).
     */
    private fun mustPaint(list: List<StreamOverlayWeb>): Boolean {
        var paint = forcePaint || list != lastPages || ++skipped >= FPS
        for (page in list) if (page.takeDirty()) paint = true
        if (paint) {
            forcePaint = false
            lastPages = list
            skipped = 0
        }
        return paint
    }

    companion object {
        private const val TAG = "StreamOverlay"
        const val FPS = 15
    }
}
