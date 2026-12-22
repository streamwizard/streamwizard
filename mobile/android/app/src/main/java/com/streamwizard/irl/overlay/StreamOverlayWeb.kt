package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.webkit.WebView
import com.streamwizard.irl.media.audio.OverlayStreamMix
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/**
 * The page of one overlay sent with the stream (SWIRL-358): a WebView never attached to a window,
 * laid out at density x the overlay's size (the page sees width x height CSS pixels, as in an OBS
 * browser source) and software-drawn by [StreamOverlayPainter] into the GL stage's overlay input
 * ([drawInto]), together with the other stream overlays (SWIRL-464). Hardened as the phone overlays ([configureOverlayWebView]). A crashed renderer rebuilds
 * it ([restartAllowed]); a page that fails to load is retried after [LOAD_RETRY_MS]. Main thread
 * only; logs the host, never the URL (a credential).
 *
 * Facts from the earlier app (irl-app WebLayer), not to re-try: a hardware canvas draws nothing
 * for a detached WebView; a VirtualDisplay shows nothing on Samsung; an attached WebView loses
 * iframes in `View.draw()`; a detached one never ticks requestAnimationFrame (hence [RAF_SHIM]).
 */
internal class StreamOverlayWeb(
    private val context: Context,
    overlay: Overlay,
    private val origin: OverlayOrigin,
    /** Throws when the WebView provider is missing, disabled or updating. */
    private val newView: (Context) -> WebView = ::WebView,
    /** The page left the stream for good: its renderer keeps crashing (or no new view could be made). */
    private val onGaveUp: () -> Unit = {},
    /** Where the page's sound goes when its tap is on (SWIRL-363). */
    private val mix: OverlayStreamMix? = null,
) {
    /** The overlay as started; its placement follows [place]. */
    var overlay: Overlay = overlay
        private set

    // Own handler: destroy() removes exactly what this page posted.
    private val handler = Handler(Looper.getMainLooper())
    private var view: WebView? = null

    // The current view's sound link, and the last [applySound] (null: none yet, the page stays muted with the tap off).
    private var sound: OverlayGainLink<*>? = null
    private var soundState: Overlay? = null

    /** A view whose renderer died, waiting for [rebuild] to destroy it; never drawn or loaded. */
    private var dead: WebView? = null
    private var destroyed = false
    private val restarts = ArrayDeque<Long>()
    private var layoutW = 1
    private var layoutH = 1
    private var drawFailed = false
    private val reload = Runnable { view?.loadUrl(overlay.url) }

    // SWIRL-476: the page asked for a redraw since [takeDirty]; tracked only for an [InvalidationWebView].
    private val dirty = AtomicBoolean(true)

    /** Whether the page changed since the last call (a new or gone view counts), and clears it; always for a plain WebView. */
    fun takeDirty(): Boolean {
        val v = view
        if (v != null && v !is InvalidationWebView) return true
        return dirty.getAndSet(false)
    }

    /** False when no WebView could be made: nothing runs, the stream goes on without the page. */
    fun start(): Boolean {
        if (!build()) return false
        Log.i(TAG, "stream overlay on ${origin.host} at ${overlay.width}x${overlay.height}")
        return true
    }

    /** The overlay's sound settings (SWIRL-363): kept, and applied now and to every rebuilt view. */
    fun applySound(o: Overlay) {
        soundState = o
        view?.let { applyOverlaySound(it, sound, o) }
    }

    /** [o]'s placement (SWIRL-65): the next frame draws the page there; never a reload. */
    fun place(o: Overlay) {
        if (o.placement == overlay.placement) return
        overlay = overlay.copy(placement = o.placement)
        dirty.set(true)
    }

    /**
     * Refresh (SWIRL-515): the page loads again in the same view; a pending load retry and the old
     * page's queued shim calls are dropped. Only with a view: a pending rebuild is posted only without one.
     */
    fun reloadPage() {
        val v = view ?: return
        handler.removeCallbacksAndMessages(null)
        v.loadUrl(overlay.url)
    }

    fun destroy() {
        destroyed = true
        closeSound()
        handler.removeCallbacksAndMessages(null)
        view?.destroy()
        view = null
        dead?.destroy()
        dead = null
    }

    private fun build(): Boolean {
        if (destroyed) return false
        val density = context.resources.displayMetrics.density
        layoutW = (overlay.width * density).roundToInt().coerceAtLeast(1)
        layoutH = (overlay.height * density).roundToInt().coerceAtLeast(1)
        val v = try {
            newView(context)
        } catch (e: Throwable) {
            // Throwable: a provider that is loading or updating can also throw an Error (UnsatisfiedLinkError).
            Log.w(TAG, "no WebView for the stream overlay on ${origin.host} (${e.javaClass.simpleName}); the stream goes on without it")
            return false
        }
        dirty.set(true)
        (v as? InvalidationWebView)?.onInvalidate = { dirty.set(true) }
        try {
            sound = configureOverlayWebView(v, origin, overlay.shareLocation, onGone = { onGone(v) }, onLoadFailed = ::retryLater, onPageFinished = { injectShim() }, mix = mix)
            soundState?.let { applyOverlaySound(v, sound, it) }
            // Software through and through: GPU-composited layers (CSS transforms, will-change) are missing from a software draw otherwise.
            v.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
            // shortcut: laid out at full density (the page's device-width is its CSS width) and scaled down per draw; a viewport override would save memory, if the S24 shows heat or memory pressure
            v.measure(View.MeasureSpec.makeMeasureSpec(layoutW, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(layoutH, View.MeasureSpec.EXACTLY))
            v.layout(0, 0, layoutW, layoutH)
            v.onResume()
            v.loadUrl(overlay.url)
        } catch (e: Throwable) {
            Log.w(TAG, "stream overlay WebView on ${origin.host} did not set up (${e.javaClass.simpleName})")
            closeSound()
            runCatching { v.destroy() }
            return false
        }
        view = v
        return true
    }

    /** [v]'s renderer died: from now on nothing touches it; [rebuild] destroys it after this callback. */
    private fun onGone(v: WebView) {
        if (destroyed || view !== v) return
        view = null
        dirty.set(true)
        closeSound()
        dead = v
        handler.post(::rebuild)
    }

    /** A new view, unless it keeps crashing (or cannot be made); then the stream goes on without the page. */
    private fun rebuild() {
        dead?.destroy()
        dead = null
        if (destroyed) return
        val now = SystemClock.elapsedRealtime()
        if (restartAllowed(restarts, now)) {
            restarts.addLast(now)
            if (build()) return
        }
        Log.w(TAG, "stream overlay on ${origin.host} keeps crashing; off for this camera run")
        handler.removeCallbacksAndMessages(null)
        // No view: the painter leaves it out of the next frame, so its last picture does not stay.
        onGaveUp()
    }

    /** The view's frames leave the stream mix. */
    private fun closeSound() {
        sound?.close()
        sound = null
    }

    private fun retryLater() {
        if (destroyed) return
        handler.removeCallbacks(reload)
        handler.postDelayed(reload, LOAD_RETRY_MS)
    }

    /** After the page's own scripts (earlier broke React hydration), retried: widget iframes appear once its config loads. */
    private fun injectShim() {
        if (destroyed) return
        // The handler, not view.postDelayed: a detached view's own queue never runs.
        for (delay in SHIM_DELAYS_MS) handler.postDelayed({ view?.evaluateJavascript(RAF_SHIM, null) }, delay)
    }

    /**
     * The page into [canvas] (the shared overlay input, the whole stream frame) at its placement
     * ([placementRect], as on the phone), cropped, turned and see-through as placed (SWIRL-513).
     * Nothing while there is no live view. A failure skips this page's frame only, never the others'.
     */
    fun drawInto(canvas: Canvas) {
        val v = view ?: return
        val w = canvas.width.toFloat()
        val h = canvas.height.toFloat()
        val p = overlay.placement?.clamped() ?: OverlayPlacement()
        val r = placementRect(overlay, w / h)
        val c = visibleRect(overlay, w / h)
        val save = canvas.save()
        try {
            if (p.rotation != 0f) canvas.rotate(p.rotation, p.cx * w, p.cy * h)
            canvas.clipRect(c.left * w, c.top * h, c.right * w, c.bottom * h)
            // shortcut: a see-through page costs a layer the size of what shows, per painted frame; a per-page bitmap cache if the S24 shows heat
            if (p.opacity < 1f) canvas.saveLayerAlpha(c.left * w, c.top * h, c.right * w, c.bottom * h, (p.opacity * 255).roundToInt())
            canvas.translate(r.left * w, r.top * h)
            canvas.scale((r.right - r.left) * w / layoutW, (r.bottom - r.top) * h / layoutH)
            v.draw(canvas)
        } catch (e: Exception) {
            if (!drawFailed) Log.w(TAG, "stream overlay draw on ${origin.host} failed (${e.javaClass.simpleName})")
            drawFailed = true
            // Drawn wrong or not at all: again next frame.
            dirty.set(true)
        } finally {
            canvas.restoreToCount(save)
        }
    }

    companion object {
        private const val TAG = "StreamOverlay"
        private val SHIM_DELAYS_MS = longArrayOf(0L, 500L, 1_000L, 2_000L, 4_000L)

        /**
         * Detached WebViews draw iframes in `View.draw()` but never tick requestAnimationFrame,
         * so animated widgets freeze at their entrance. Patches iframe srcdoc content (where
         * overlay widgets live) so its rAF falls back to a 33 ms timer when the real one never fires.
         * It hands out its own ids and patches cancelAnimationFrame to clear both the timer and
         * the real request, so a cancelled loop stops. Constant text: nothing is interpolated.
         *
         * Also gives every box a transparent outline, in the page and in srcdoc iframes (SWIRL-358).
         * WebView's software draw (Chromium cc, PictureLayerImpl::AppendQuadsForResourcelessSoftwareDraw)
         * squeezes a layer's picture into the part that was painted when that part is smaller than
         * the layer, and Blink sizes a layer by the boxes in it, painted or not: text next to an
         * animated (composited) element came out at about half size. The outline paints 1px around
         * each box, so the painted part covers the layer. Page outline rules still win (no !important).
         * The page gets it as an adopted stylesheet (no DOM node, no CSP style-src); shadow roots are not reached.
         */
        private val RAF_SHIM = """
            (function() {
              if (window.__swRafShim) return;
              window.__swRafShim = 1;
              var rule = "*,::before,::after{outline:1px solid transparent}";
              var shim = "<style>" + rule + "</style><script>(function(){var raf=window.requestAnimationFrame?window.requestAnimationFrame.bind(window):null;var caf=window.cancelAnimationFrame?window.cancelAnimationFrame.bind(window):null;var next=1,pending={};function drop(id){var e=pending[id];if(!e)return null;delete pending[id];clearTimeout(e.t);if(caf&&e.r)caf(e.r);return e;}window.requestAnimationFrame=function(cb){var id=next++;var e={};pending[id]=e;function run(ts){if(drop(id))cb(ts);}e.t=setTimeout(function(){run(performance.now());},33);if(raf)e.r=raf(run);return id;};window.cancelAnimationFrame=function(id){drop(id);};})();<\/script>";
              var desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
              if (desc && desc.set) {
                Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
                  get: desc.get,
                  set: function(v) { desc.set.call(this, shim + v); },
                  configurable: true
                });
              }
              var sa = Element.prototype.setAttribute;
              Element.prototype.setAttribute = function(n, v) {
                if (this.tagName === 'IFRAME' && String(n).toLowerCase() === 'srcdoc') { v = shim + v; }
                return sa.call(this, n, v);
              };
              // Last, and no DOM node: a throw cannot cost the rAF patches above, and React hydration never sees it.
              try {
                var ss = new CSSStyleSheet();
                ss.replaceSync(rule);
                document.adoptedStyleSheets = document.adoptedStyleSheets.concat(ss);
              } catch (e) {}
            })();
        """.trimIndent()
    }
}
