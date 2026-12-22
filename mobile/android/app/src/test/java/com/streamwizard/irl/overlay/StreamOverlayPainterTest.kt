package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.os.Looper
import android.view.Surface
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

/** SWIRL-476/499 repaint-on-change (on by default): a frame is drawn only when a page changed, or once a second. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class StreamOverlayPainterTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    /** Fills the canvas with [color] on each draw and counts the draws. */
    internal class ColorView(context: Context, private val color: Int) : InvalidationWebView(context) {
        var draws = 0

        override fun draw(canvas: Canvas) {
            draws++
            canvas.drawColor(color)
        }
    }

    /** Hands out a canvas on its own bitmap; counts the posted frames. */
    class BitmapSurface(w: Int, h: Int) : Surface(SurfaceTexture(0)) {
        val bitmap: Bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        var frames = 0

        override fun isValid() = true

        override fun lockCanvas(inOutDirty: Rect?) = Canvas(bitmap)

        override fun unlockCanvasAndPost(canvas: Canvas) {
            frames++
        }
    }

    private val views = mutableListOf<ColorView>()
    private val pages = mutableListOf<StreamOverlayWeb>()
    private val surface = BitmapSurface(64, 36)
    private val painter = StreamOverlayPainter({ pages.toList() }) { true }.also { it.surface = surface }

    private fun page(id: String, color: Int) {
        val o = Overlay(id, OverlayKind.CUSTOM, id, "https://o.example/$id", 1920, 1080, showOnPhone = true, inStream = true)
        val p = StreamOverlayWeb(context, o, OverlayOrigin("https", "o.example"), newView = { ColorView(it, color).also { v -> views += v } })
        check(p.start())
        pages += p
    }

    /** [n] painter ticks: a tick is due every 66.7 ms, so 67 ms each stays at or past it. */
    private fun ticks(n: Int) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(n * (1_000L / StreamOverlayPainter.FPS + 1)))

    private fun draws() = views.map { it.draws }

    private fun top() = surface.bitmap.getPixel(32, 18)

    @After
    fun tearDown() {
        painter.setRunning(false)
        pages.forEach { it.destroy() }
    }

    @Test
    fun `no frame while nothing changed, the whole stack in list order when one page did`() {
        page("bottom", Color.RED)
        page("middle", Color.GREEN)
        page("top", Color.BLUE)
        painter.setRunning(true)
        ticks(1)
        assertEquals(listOf(1, 1, 1), draws())
        assertEquals(Color.BLUE, top())

        ticks(3)
        assertEquals("nothing changed: no new frame", listOf(1, 1, 1), draws())
        val frames = surface.frames

        views[0].postInvalidateOnAnimation()
        ticks(1)
        assertEquals(listOf(2, 2, 2), draws())
        assertEquals(frames + 1, surface.frames)
        assertEquals("the last page stays on top", Color.BLUE, top())
    }

    @Test
    fun `idle pages are redrawn once a second anyway`() {
        page("a", Color.RED)
        page("b", Color.GREEN)
        painter.setRunning(true)
        ticks(1)
        ticks(StreamOverlayPainter.FPS + 1)
        assertEquals(listOf(2, 2), draws())
    }

    @Test
    fun `one page draws again only when it changed`() {
        page("only", Color.RED)
        painter.setRunning(true)
        ticks(1)
        ticks(2)
        assertEquals(listOf(1), draws())
        views[0].postInvalidateOnAnimation()
        ticks(1)
        assertEquals(listOf(2), draws())
        assertEquals(Color.RED, top())
    }
}
