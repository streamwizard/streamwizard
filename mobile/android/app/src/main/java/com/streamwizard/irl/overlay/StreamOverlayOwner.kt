package com.streamwizard.irl.overlay

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Surface
import android.webkit.WebView
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.StreamOverlayTarget
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.power.PipePowerSwitches

/**
 * The overlays sent with the stream (SWIRL-358, SWIRL-464), on the main thread: tells the stream's
 * pipeline which input size it wants ([setWanted]) for the overlays switched on with "Send with
 * stream" ([streamOverlays]), runs one page ([StreamOverlayWeb]) per overlay, and paints them all
 * in list order into the one surface the pipeline hands over ([StreamOverlayPainter]). The input
 * covers the stream frame (at most [INPUT_CAP] pixels); each page sits at its placement in it
 * (SWIRL-65), so a move or resize repaints without a reload or a new input. A page loads at the
 * first surface of a pipeline run (preview or stream, also in the background), keeps running
 * through a video restart or an input size change (null, then a new surface), and is destroyed
 * when the pipeline stops or its overlay is switched off, changed or removed (sign-out empties the
 * list). A page's faults take out that overlay only. Without an overlay for the stream no WebView
 * is ever made.
 */
internal class StreamOverlayOwner(
    private val context: Context,
    private val setWanted: (VideoSize?, StreamOverlayTarget) -> Unit,
    /** Views that report invalidations, for the painter's repaint-on-change (SWIRL-476/499). */
    private val newView: (Context) -> WebView = ::InvalidationWebView,
    /** Why a page is not in the stream, for the streamer (names the overlay; never the URL). */
    private val tell: (String) -> Unit = {},
    /** The pages' sound into the stream audio (SWIRL-363): these pages, not the phone ones, sound for their overlays. */
    private val mix: OverlayStreamMix? = null,
) : StreamOverlayTarget {
    private val main = Handler(Looper.getMainLooper())

    // Main thread only. [surface] is ours once handed over: released when replaced or stopped ([takeSurface]).
    private var overlays: List<Overlay> = emptyList()
    private var wanted = false
    private var surface: Surface? = null
    private val web = HashMap<String, StreamOverlayWeb>()

    /** Pages whose renderer kept crashing: left in [web] (not restarted this run), not painted for. */
    private val gaveUp = HashSet<String>()
    private val painter = StreamOverlayPainter({ pages }) { PipePowerSwitches.read(context).overlayRepaintOnChange }

    /** Overlays whose trouble the streamer heard: once per pipeline run and overlay. */
    private val told = HashSet<String>()

    /** The running pages, in list order (bottom first). */
    internal val pages: List<StreamOverlayWeb> get() = overlays.mapNotNull { web[it.id] }

    /** Main thread: the saved overlay list changed. */
    fun onOverlays(list: List<Overlay>) {
        val next = list.streamOverlays()
        val old = overlays.associateBy { it.id }
        overlays = next
        for (o in old.values) {
            val now = next.firstOrNull { it.id == o.id }
            if (now != null && samePage(now, o)) {
                // A new name, sound setting or placement: same page, no reload.
                web[o.id]?.let {
                    it.applySound(now)
                    it.place(now)
                }
                continue
            }
            web.remove(o.id)?.destroy()
            gaveUp.remove(o.id)
            told.remove(o.id)
        }
        // New or changed pages only: a volume drag must not retry the failed ones (the next surface does).
        val fresh = next.filter { o -> old[o.id]?.let { samePage(o, it) } != true }
        val on = next.isNotEmpty()
        val switched = on != wanted
        if (switched) {
            wanted = on
            // Off: the input is about to go, stop painting into it now.
            takeSurface(null)
        }
        // Also on a page change: an input the GL stage dropped attaches again (a no-op otherwise).
        if (switched || fresh.isNotEmpty() || old.keys != next.mapTo(HashSet()) { it.id }) setWanted(INPUT_CAP.takeIf { on }, this)
        if (surface != null) fresh.forEach { if (it.id !in web) startWeb(it) }
        sync()
    }

    /**
     * Main thread, Refresh (SWIRL-515): each running page loads again in its own view; one that
     * gave up (or never started) gets a fresh one. The input and its surface stay.
     */
    fun reload() {
        for (id in gaveUp) {
            web.remove(id)?.destroy()
            told.remove(id)
        }
        gaveUp.clear()
        web.values.forEach { it.reloadPage() }
        if (surface != null) startMissing()
        sync()
    }

    // shortcut: a new pipeline run (CameraEncodePipeline.start stops the old one first) reloads the pages, and a surface posted just before a size change may reach the painter for a frame or two; key surfaces by run/size if the S24 shows either
    override fun onSurface(surface: Surface?) {
        main.post {
            takeSurface(surface)
            if (surface != null) startMissing()
            sync()
        }
    }

    override fun onStopped() {
        main.post {
            stopAll()
            takeSurface(null)
            told.clear()
            gaveUp.clear()
            sync()
        }
    }

    /** The location switch (SWIRL-387) is fixed per WebView: a change reloads the page. Placement (SWIRL-65) never does. */
    private fun samePage(a: Overlay, b: Overlay) = a.url == b.url && a.width == b.width && a.height == b.height && a.shareLocation == b.shareLocation

    private fun sync() = painter.setRunning(surface != null && web.keys.any { it !in gaveUp })

    private fun report(o: Overlay, message: String) {
        if (!told.add(o.id)) return
        tell("${o.name}: $message")
    }

    /** [s] (or none) for the painter; the one before is released here, exactly once, pages or not. */
    private fun takeSurface(s: Surface?) {
        val old = surface
        surface = s
        painter.surface = s
        if (old != null && old !== s) old.release()
    }

    /** A page for each stream overlay without one (also one whose WebView could not be made before). */
    private fun startMissing() {
        for (o in overlays) if (o.id !in web) startWeb(o)
    }

    private fun startWeb(o: Overlay) {
        val origin = allowedOverlayOrigin(o.url, BuildConfig.DEBUG)
        if (origin == null) {
            Log.w(TAG, "stream overlay ${o.id}: its URL is not allowed")
            report(o, "not in the stream, its address is not allowed")
            return
        }
        val page = StreamOverlayWeb(context, o, origin, newView, onGaveUp = { onGaveUp(o) }, mix = mix)
        page.applySound(o)
        // No WebView (provider missing, disabled or updating): the stream goes on without the page.
        if (runCatching { page.start() }.getOrDefault(false)) web[o.id] = page else report(o, "not in the stream, the phone's web view is not available")
    }

    private fun onGaveUp(o: Overlay) {
        gaveUp += o.id
        report(o, "left the stream, its page keeps crashing")
        sync()
    }

    private fun stopAll() {
        web.values.forEach { it.destroy() }
        web.clear()
    }

    companion object {
        private const val TAG = "StreamOverlay"

        /** The overlay input's pixel cap: a 1080p canvas, as the usual 1920x1080 page cost before SWIRL-65. */
        internal val INPUT_CAP = VideoSize(1920, 1080)
    }
}
