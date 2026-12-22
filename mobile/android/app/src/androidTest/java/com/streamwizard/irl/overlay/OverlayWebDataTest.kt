package com.streamwizard.irl.overlay

import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * SWIRL-389 on a real WebView: a page that set a cookie and localStorage sees neither after
 * [clearOverlayWebData] (the Settings button and log-out). The page is served from an https
 * origin by the client, so no network is needed.
 */
@RunWith(AndroidJUnit4::class)
class OverlayWebDataTest {
    private val instr = InstrumentationRegistry.getInstrumentation()
    private lateinit var view: WebView

    private val page = """
        <html><body><script>
        if (location.search === '?set') {
          document.cookie = 'swl=1; path=/; max-age=3600; Secure';
          localStorage.setItem('swl', '1');
        }
        </script></body></html>
    """.trimIndent()

    @SuppressLint("SetJavaScriptEnabled")
    private fun load(query: String) {
        val done = CountDownLatch(1)
        instr.runOnMainSync {
            if (!::view.isInitialized) {
                view = WebView(instr.targetContext)
                view.settings.javaScriptEnabled = true
                view.settings.domStorageEnabled = true
            }
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? =
                    if (r.url.host == "overlay.test") WebResourceResponse("text/html", "utf-8", page.byteInputStream()) else null

                override fun onPageFinished(v: WebView, url: String) = done.countDown()
            }
            view.loadUrl("https://overlay.test/$query")
        }
        assertTrue("page load", done.await(10, TimeUnit.SECONDS))
    }

    /** What the page sees: its cookies and its localStorage value. */
    private fun seen(): String {
        val out = CountDownLatch(1)
        var result = ""
        instr.runOnMainSync {
            view.evaluateJavascript("document.cookie + '|' + localStorage.getItem('swl')") {
                result = it
                out.countDown()
            }
        }
        assertTrue("js", out.await(5, TimeUnit.SECONDS))
        return result
    }

    @Test
    fun clearRemovesCookieAndStorage() {
        load("?set")
        assertEquals("\"swl=1|1\"", seen())

        instr.runOnMainSync { clearOverlayWebData() }

        // Both calls are async: reload until the page sees neither, or fail after 5 s.
        val until = System.currentTimeMillis() + 5_000
        var now: String
        do {
            load("?read")
            now = seen()
        } while (now != "\"|null\"" && System.currentTimeMillis() < until)
        assertEquals("\"|null\"", now)
        instr.runOnMainSync { view.destroy() }
    }
}
