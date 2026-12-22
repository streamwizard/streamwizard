package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.Rect
import android.webkit.WebView
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-476 switch 8: a page is dirty when new and after each invalidation of its view, until taken. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class InvalidationWebViewTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val overlay = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1280, 720, showOnPhone = true, inStream = true)

    @Test
    fun `dirty when new, then only after an invalidation`() {
        var view: InvalidationWebView? = null
        val page = StreamOverlayWeb(context, overlay, OverlayOrigin("https", "o.example"), newView = { InvalidationWebView(it).also { v -> view = v } })
        assertTrue(page.start())
        assertTrue(page.takeDirty())
        assertFalse(page.takeDirty())
        view!!.postInvalidateOnAnimation()
        assertTrue(page.takeDirty())
        view!!.invalidate()
        view!!.postInvalidate()
        assertTrue(page.takeDirty())
        assertFalse(page.takeDirty())
        for (ask in listOf<(InvalidationWebView) -> Unit>(
            { @Suppress("DEPRECATION") it.invalidate(Rect(0, 0, 1, 1)) },
            { @Suppress("DEPRECATION") it.invalidate(0, 0, 1, 1) },
            { it.postInvalidate(0, 0, 1, 1) },
            { it.postInvalidateDelayed(10) },
            { it.postInvalidateDelayed(10, 0, 0, 1, 1) },
            { it.postInvalidateOnAnimation(0, 0, 1, 1) },
        )) {
            ask(view!!)
            assertTrue(page.takeDirty())
            assertFalse(page.takeDirty())
        }
        page.destroy()
    }

    @Test
    fun `a plain WebView is always dirty (painter and pages disagree about the switch)`() {
        val page = StreamOverlayWeb(context, overlay, OverlayOrigin("https", "o.example"), newView = ::WebView)
        assertTrue(page.start())
        assertTrue(page.takeDirty())
        assertTrue(page.takeDirty())
        page.destroy()
    }
}
