package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.SurfaceTexture
import android.os.Looper
import android.util.AndroidRuntimeException
import android.view.Surface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import com.streamwizard.irl.media.camera.VideoSize
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** SWIRL-358, SWIRL-464: the stream overlays' pages run only with the pipeline and survive a video restart. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class StreamOverlayOwnerTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val wanted = mutableListOf<VideoSize?>()
    private val owner = StreamOverlayOwner(context, setWanted = { size, _ -> wanted += size })
    private val surfaces = mutableListOf<CountingSurface>()

    /** Counts its releases: each handed-over surface must be released exactly once. */
    class CountingSurface : Surface(SurfaceTexture(0)) {
        var releases = 0

        override fun release() {
            releases++
            super.release()
        }
    }

    private fun overlay(id: String, inStream: Boolean = true, width: Int = 1920, height: Int = 1080) =
        Overlay(id, OverlayKind.CUSTOM, "Overlay $id", "https://o.example/$id", width, height, showOnPhone = true, inStream = inStream)

    private fun surface() = CountingSurface().also { surfaces += it }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** The one running page, or null (the tests with a single stream overlay). */
    private val StreamOverlayOwner.page get() = pages.singleOrNull()

    @After
    fun tearDown() {
        owner.onStopped()
        idle()
        // Every surface handed to the owner is released exactly once, whatever the path.
        assertEquals(surfaces.map { 1 }, surfaces.map { it.releases })
    }

    @Test
    fun `without an overlay for the stream nothing is wanted and no page is made`() {
        owner.onOverlays(emptyList())
        owner.onOverlays(listOf(overlay("a", inStream = false)))
        owner.onSurface(surface())
        idle()
        assertEquals(emptyList<VideoSize?>(), wanted)
        assertNull(owner.page)
    }

    @Test
    fun `the page loads at the first surface, survives a video restart and ends with the pipeline`() {
        owner.onOverlays(listOf(overlay("a")))
        assertEquals(listOf<VideoSize?>(VideoSize(1920, 1080)), wanted)
        assertNull(owner.page)
        owner.onSurface(surface())
        idle()
        val page = owner.page
        assertNotNull(page)
        // A video restart: null, then the new stage's surface. Same page, not reloaded.
        owner.onSurface(null)
        owner.onSurface(surface())
        idle()
        assertSame(page, owner.page)
        owner.onStopped()
        idle()
        assertNull(owner.page)
        // The next pipeline run loads it again.
        owner.onSurface(surface())
        idle()
        assertNotNull(owner.page)
    }

    @Test
    fun `switched off or the list emptied by sign-out drops the page and the wish`() {
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        owner.onOverlays(listOf(overlay("a", inStream = false)))
        assertNull(owner.page)
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        owner.onOverlays(emptyList())
        assertNull(owner.page)
        assertEquals(listOf(VideoSize(1920, 1080), null, VideoSize(1920, 1080), null), wanted)
    }

    @Test
    fun `a rename keeps the page, another page of the same size starts on the same surface`() {
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        val page = owner.page
        owner.onOverlays(listOf(overlay("a").copy(name = "Renamed")))
        assertSame(page, owner.page)
        // SWIRL-363: sound settings change on the running page too.
        owner.onOverlays(listOf(overlay("a").copy(muted = true, soundMode = OverlaySoundMode.BOTH, streamVolume = 0.3f, volume = 0f)))
        assertSame(page, owner.page)
        owner.onOverlays(listOf(overlay("a", inStream = false), overlay("b")))
        assertNotNull(owner.page)
        assertNotSame(page, owner.page)
    }

    @Test
    fun `the location switch (SWIRL-387) starts a new page on the same surface`() {
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        val page = owner.page
        owner.onOverlays(listOf(overlay("a").copy(shareLocation = true)))
        assertNotNull(owner.page)
        assertNotSame(page, owner.page)
        // Same size asked again: a no-op for the pipeline, unless the GL stage dropped the input.
        assertEquals(listOf(VideoSize(1920, 1080), VideoSize(1920, 1080)), wanted)
    }

    @Test
    fun `another page size keeps the input, its page starts on the same surface`() {
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        owner.onOverlays(listOf(overlay("a", inStream = false), overlay("b", width = 1280, height = 720)))
        assertEquals("b", owner.page?.overlay?.id)
        assertEquals(setOf(StreamOverlayOwner.INPUT_CAP), wanted.toSet())
    }

    @Test
    fun `a move or resize (SWIRL-65) keeps the page and the input, the page takes the new place`() {
        owner.onOverlays(listOf(overlay("a")))
        owner.onSurface(surface())
        idle()
        val page = owner.page
        val placed = OverlayPlacement(0.2f, 0.8f, 0.3f)
        owner.onOverlays(listOf(overlay("a").copy(placement = placed)))
        assertSame(page, owner.page)
        assertEquals(placed, owner.page?.overlay?.placement)
        assertEquals(1, wanted.size)
        owner.onOverlays(listOf(overlay("a")))
        assertSame(page, owner.page)
        assertNull(owner.page?.overlay?.placement)
    }

    @Test
    fun `each surface is released once - on a new one, on null, on stop, and without a page`() {
        val a = surface()
        val b = surface()
        owner.onSurface(a)
        idle()
        assertEquals(0, a.releases)
        owner.onSurface(b)
        owner.onSurface(null)
        idle()
        assertEquals(1, a.releases)
        assertEquals(1, b.releases)
        // No overlay, no page: still released at the stop.
        val c = surface()
        owner.onSurface(c)
        owner.onStopped()
        idle()
        assertEquals(1, c.releases)
        // Switched off lets go of the old one at once; the pipeline's null after it releases nothing twice.
        owner.onOverlays(listOf(overlay("a")))
        val d = surface()
        owner.onSurface(d)
        idle()
        owner.onOverlays(emptyList())
        assertEquals(1, d.releases)
        owner.onSurface(null)
        idle()
        assertEquals(1, d.releases)
    }

    @Test
    fun `a WebView that cannot be made leaves no page and does not throw`() {
        val broken = StreamOverlayOwner(context, setWanted = { _, _ -> }, newView = { throw AndroidRuntimeException("no WebView provider") })
        broken.onOverlays(listOf(overlay("a")))
        broken.onSurface(surface())
        idle()
        assertNull(broken.page)
        broken.onStopped()
        idle()
    }

    @Test
    fun `an Error from the WebView provider does not escape either`() {
        val told = mutableListOf<String>()
        val broken = StreamOverlayOwner(context, setWanted = { _, _ -> }, newView = { throw UnsatisfiedLinkError("provider updating") }, tell = { told += it })
        broken.onOverlays(listOf(overlay("a")))
        broken.onSurface(surface())
        idle()
        assertNull(broken.page)
        // Told once, also when the next restart's surface fails the same way; again in the next pipeline run.
        broken.onSurface(surface())
        idle()
        assertEquals(1, told.size)
        broken.onStopped()
        broken.onSurface(surface())
        idle()
        assertEquals(2, told.size)
        assertTrue(told.all { "web view" in it })
        broken.onStopped()
        idle()
    }

    @Test
    fun `an address that is not allowed is told once, without the address`() {
        val told = mutableListOf<String>()
        val o = StreamOverlayOwner(context, setWanted = { _, _ -> }, tell = { told += it })
        o.onOverlays(listOf(overlay("a").copy(url = "javascript:alert('secret')")))
        o.onSurface(surface())
        o.onSurface(surface())
        idle()
        assertNull(o.page)
        assertEquals(1, told.size)
        assertFalse(told[0].contains("secret"))
        o.onStopped()
        idle()
    }

    @Test
    fun `several overlays run a page each, in list order, on one input`() {
        owner.onOverlays(listOf(overlay("a", width = 1280, height = 720), overlay("b"), overlay("c", inStream = false), overlay("d")))
        assertEquals(listOf<VideoSize?>(VideoSize(1920, 1080)), wanted)
        owner.onSurface(surface())
        idle()
        assertEquals(listOf("a", "b", "d"), owner.pages.map { it.overlay.id })
        val b = owner.pages[1]
        // Switching one off takes out that page only; the others keep theirs (no reload).
        owner.onOverlays(listOf(overlay("a", width = 1280, height = 720), overlay("b"), overlay("c", inStream = false), overlay("d", inStream = false)))
        assertEquals(listOf("a", "b"), owner.pages.map { it.overlay.id })
        assertSame(b, owner.pages[1])
        assertEquals(setOf(VideoSize(1920, 1080)), wanted.toSet())
        // A reorder paints in the new order with the same pages.
        owner.onOverlays(listOf(overlay("b"), overlay("a", width = 1280, height = 720)))
        assertEquals(listOf("b", "a"), owner.pages.map { it.overlay.id })
        assertSame(b, owner.pages[0])
    }

    @Test
    fun `a larger overlay starts on the same input, the running page stays`() {
        owner.onOverlays(listOf(overlay("a", width = 1280, height = 720)))
        owner.onSurface(surface())
        idle()
        val a = owner.page
        owner.onOverlays(listOf(overlay("a", width = 1280, height = 720), overlay("b", width = 2560, height = 1440)))
        assertEquals(StreamOverlayOwner.INPUT_CAP, wanted.last())
        assertEquals(listOf("a", "b"), owner.pages.map { it.overlay.id })
        assertSame(a, owner.pages[0])
    }

    @Test
    fun `a bad address is told for that overlay only, by name, and the others still run`() {
        val told = mutableListOf<String>()
        val o = StreamOverlayOwner(context, setWanted = { _, _ -> }, tell = { told += it })
        o.onOverlays(listOf(overlay("a"), overlay("b").copy(url = "javascript:alert('secret')"), overlay("c")))
        o.onSurface(surface())
        o.onSurface(surface())
        idle()
        assertEquals(listOf("a", "c"), o.pages.map { it.overlay.id })
        assertEquals(listOf("Overlay b: not in the stream, its address is not allowed"), told)
        o.onStopped()
        idle()
    }

    @Test
    fun `a page change at the same size asks for the input again, a volume change does not`() {
        owner.onOverlays(listOf(overlay("a"), overlay("b")))
        owner.onSurface(surface())
        idle()
        assertEquals(1, wanted.size)
        owner.onOverlays(listOf(overlay("a").copy(streamVolume = 0.2f), overlay("b")))
        assertEquals(1, wanted.size)
        // After a GL drop only a new ask attaches the input again (CameraEncodePipeline.setStreamOverlay).
        owner.onOverlays(listOf(overlay("a"), overlay("b").copy(url = "https://o.example/b2")))
        assertEquals(listOf<VideoSize?>(VideoSize(1920, 1080), VideoSize(1920, 1080)), wanted)
    }

    @Test
    fun `SWIRL-515 refresh loads each page again in its own view, on the same input`() {
        val views = mutableListOf<WebView>()
        val o = StreamOverlayOwner(context, setWanted = { size, _ -> wanted += size }, newView = { WebView(it).also { v -> views += v } })
        o.onOverlays(listOf(overlay("a"), overlay("b")))
        val s = surface()
        o.onSurface(s)
        idle()
        val pages = o.pages
        views.forEach { it.loadUrl("about:blank") }
        o.reload()
        idle()
        assertEquals(pages, o.pages)
        assertEquals(2, views.size)
        assertEquals(listOf("https://o.example/a", "https://o.example/b"), views.map { shadowOf(it).lastLoadedUrl })
        assertEquals(1, wanted.size)
        assertEquals(0, s.releases)
        o.onStopped()
        idle()
    }

    @Test
    fun `SWIRL-515 refresh gives a page that gave up a new view, without a new input`() {
        val views = mutableListOf<WebView>()
        val told = mutableListOf<String>()
        val o = StreamOverlayOwner(context, setWanted = { size, _ -> wanted += size }, newView = { WebView(it).also { v -> views += v } }, tell = { told += it })
        o.onOverlays(listOf(overlay("a")))
        val s = surface()
        o.onSurface(s)
        idle()
        repeat(MAX_RESTARTS + 1) {
            shadowOf(views.last()).webViewClient.onRenderProcessGone(views.last(), crashed)
            idle()
        }
        val gone = o.page
        assertEquals(1, told.size)
        val before = views.size
        o.reload()
        idle()
        assertNotNull(o.page)
        assertNotSame(gone, o.page)
        assertEquals(before + 1, views.size)
        assertFalse(shadowOf(views.last()).wasDestroyCalled())
        assertEquals(1, wanted.size)
        assertEquals(0, s.releases)
        // Giving up again is told again: the streamer asked for this try.
        repeat(MAX_RESTARTS + 1) {
            shadowOf(views.last()).webViewClient.onRenderProcessGone(views.last(), crashed)
            idle()
        }
        assertEquals(2, told.size)
        o.onStopped()
        idle()
    }

    private val crashed = object : RenderProcessGoneDetail() {
        override fun didCrash() = true
        override fun rendererPriorityAtExit() = 0
    }
}
