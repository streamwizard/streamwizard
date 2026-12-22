package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** SWIRL-358: a dead renderer's view is never used again, and nothing is built after destroy. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class StreamOverlayWebTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val views = mutableListOf<WebView>()
    private val overlay = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1280, 720, showOnPhone = true, inStream = true)
    private val page = StreamOverlayWeb(context, overlay, OverlayOrigin("https", "o.example"), newView = { WebView(it).also { v -> views += v } })

    private val crashed = object : RenderProcessGoneDetail() {
        override fun didCrash() = true
        override fun rendererPriorityAtExit() = 0
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun renderGone(view: WebView) = shadowOf(view).webViewClient.onRenderProcessGone(view, crashed)

    @Test
    fun `a crashed renderer gets a new view and the dead one is destroyed`() {
        assertTrue(page.start())
        renderGone(views[0])
        idle()
        assertEquals(2, views.size)
        assertTrue(shadowOf(views[0]).wasDestroyCalled())
        assertFalse(shadowOf(views[1]).wasDestroyCalled())
        page.destroy()
        assertTrue(shadowOf(views[1]).wasDestroyCalled())
    }

    @Test
    fun `destroy right after a crash builds nothing and still destroys the dead view`() {
        assertTrue(page.start())
        renderGone(views[0])
        page.destroy()
        idle()
        assertEquals(1, views.size)
        assertTrue(shadowOf(views[0]).wasDestroyCalled())
        // A late callback of the dead view changes nothing.
        renderGone(views[0])
        idle()
        assertEquals(1, views.size)
    }

    @Test
    fun `a renderer that keeps crashing gives up once`() {
        var gaveUp = 0
        val crashing = StreamOverlayWeb(context, overlay, OverlayOrigin("https", "o.example"), newView = { WebView(it).also { v -> views += v } }, onGaveUp = { gaveUp++ })
        assertTrue(crashing.start())
        repeat(MAX_RESTARTS + 1) {
            renderGone(views.last())
            idle()
        }
        assertEquals(MAX_RESTARTS + 1, views.size)
        assertEquals(1, gaveUp)
        assertTrue(views.all { shadowOf(it).wasDestroyCalled() })
        crashing.destroy()
    }

    @Test
    fun `a loaded page gets the transparent box outlines, in the page and in srcdoc iframes`() {
        assertTrue(page.start())
        shadowOf(views[0]).webViewClient.onPageFinished(views[0], overlay.url)
        idle()
        val js = shadowOf(views[0]).lastEvaluatedJavascript
        // The software draw squeezes a layer's text when its painted part is smaller than the layer (SWIRL-358).
        assertTrue(js.contains("outline:1px solid transparent"))
        assertTrue(js.contains("var shim = \"<style>\" + rule + \"</style><script>"))
        assertTrue(js.contains("document.adoptedStyleSheets = document.adoptedStyleSheets.concat(ss)"))
        page.destroy()
    }

    @Test
    fun `no WebView means start reports false`() {
        val broken = StreamOverlayWeb(context, overlay, OverlayOrigin("https", "o.example"), newView = { throw IllegalStateException("updating") })
        assertFalse(broken.start())
        broken.destroy()
    }

    /** Records the page's move and scale onto the frame. */
    private class RecordingCanvas(w: Int, h: Int) : Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)) {
        val moves = mutableListOf<Pair<Float, Float>>()
        val scales = mutableListOf<Pair<Float, Float>>()

        override fun translate(dx: Float, dy: Float) {
            moves += dx to dy
            super.translate(dx, dy)
        }

        override fun scale(sx: Float, sy: Float) {
            scales += sx to sy
            super.scale(sx, sy)
        }
    }

    @Test
    fun `the page is drawn at its placement in the frame, fitted without one (SWIRL-65)`() {
        assertTrue(page.start())
        val density = context.resources.displayMetrics.density
        val fitted = RecordingCanvas(1920, 1080)
        page.drawInto(fitted)
        // A 16:9 page fills a 16:9 frame.
        assertEquals(listOf(0f to 0f), fitted.moves)
        assertEquals(1920f / (1280 * density), fitted.scales.single().first, 1e-4f)
        page.place(overlay.copy(placement = OverlayPlacement(0.75f, 0.25f, 0.5f)))
        val placed = RecordingCanvas(1920, 1080)
        page.drawInto(placed)
        // Half size, in the top right quarter.
        assertEquals(listOf(960f to 0f), placed.moves)
        assertEquals(960f / (1280 * density), placed.scales.single().first, 1e-4f)
        page.destroy()
    }
}
