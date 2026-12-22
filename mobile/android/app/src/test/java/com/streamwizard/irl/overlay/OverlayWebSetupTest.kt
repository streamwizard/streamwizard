package com.streamwizard.irl.overlay

import android.Manifest
import android.content.Context
import android.net.Uri
import android.view.ViewGroup
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.TestWebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.streamwizard.irl.auth.AuthState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowJsResult

/** SWIRL-62: the overlay WebView is locked down; sign-out forgets the overlays. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OverlayWebSetupTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val origin = OverlayOrigin("https", "alerts.example.com")
    private var loadFailures = 0
    private val view = WebView(context).also { configureOverlayWebView(it, origin, shareLocation = false, onGone = {}, onLoadFailed = { loadFailures++ }) }
    private val client = shadowOf(view).webViewClient
    private val chrome = shadowOf(view).webChromeClient

    private fun request(url: String, mainFrame: Boolean, method: String = "GET") = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = mainFrame
        override fun isRedirect() = false
        override fun hasGesture() = false
        override fun getMethod() = method
        override fun getRequestHeaders() = emptyMap<String, String>()
    }

    @Test
    fun `SWIRL-513 a phone overlay page keeps a layout height, for 100vh`() {
        val host = OverlayHostView(context, "https://alerts.example.com/")
        assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, host.layoutParams.height)
        assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, host.layoutParams.width)
    }

    @Test
    fun `no file or content access, no mixed content`() {
        assertFalse(view.settings.allowFileAccess)
        assertFalse(view.settings.allowContentAccess)
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, view.settings.mixedContentMode)
        assertTrue(view.settings.mediaPlaybackRequiresUserGesture)
    }

    @Test
    fun `permission requests are denied`() {
        var denied = false
        var granted = false
        chrome.onPermissionRequest(object : PermissionRequest() {
            override fun getOrigin(): Uri = Uri.parse("https://alerts.example.com")
            override fun getResources() = arrayOf(RESOURCE_VIDEO_CAPTURE)
            override fun grant(resources: Array<out String>?) { granted = true }
            override fun deny() { denied = true }
        })
        assertTrue(denied)
        assertFalse(granted)
    }

    @Test
    fun `location only with the switch on, the overlay's own scheme and host, and the permission`() {
        val o = OverlayOrigin("https", "alerts.example.com")
        assertTrue(geolocationAllowed(true, o, "https://alerts.example.com/", permitted = true))
        assertTrue(geolocationAllowed(true, o, "https://alerts.example.com", permitted = true))
        assertTrue(geolocationAllowed(true, o, "HTTPS://Alerts.Example.com/", permitted = true))
        assertFalse(geolocationAllowed(false, o, "https://alerts.example.com/", permitted = true))
        assertFalse(geolocationAllowed(true, o, "https://alerts.example.com/", permitted = false))
        assertFalse(geolocationAllowed(true, o, "https://evil.example.com/", permitted = true))
        assertFalse(geolocationAllowed(true, o, "https://alerts.example.com.evil.net/", permitted = true))
        assertFalse(geolocationAllowed(true, o, "http://alerts.example.com/", permitted = true))
        assertFalse(geolocationAllowed(true, o, "not a url ::", permitted = true))
        assertFalse(geolocationAllowed(true, o, "", permitted = true))
        assertFalse(geolocationAllowed(true, o, null, permitted = true))
        // A debug-build localhost overlay is not the https one, and the other way round.
        val local = OverlayOrigin("http", "localhost")
        assertTrue(geolocationAllowed(true, local, "http://localhost:5173/", permitted = true))
        assertFalse(geolocationAllowed(true, local, "https://localhost/", permitted = true))
        assertFalse(geolocationAllowed(true, o, "http://localhost/", permitted = true))
    }

    @Test
    fun `the page's position prompt follows the switch and is never retained`() {
        val answers = mutableListOf<Triple<String?, Boolean, Boolean>>()
        val callback = GeolocationPermissions.Callback { o, allow, retain -> answers += Triple(o, allow, retain) }
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.ACCESS_COARSE_LOCATION)
        // Off (the default view above): denied even with the permission.
        chrome.onGeolocationPermissionsShowPrompt("https://alerts.example.com/", callback)
        val on = WebView(context).also { configureOverlayWebView(it, origin, shareLocation = true, onGone = {}, onLoadFailed = {}) }
        val onChrome = shadowOf(on).webChromeClient
        onChrome.onGeolocationPermissionsShowPrompt("https://alerts.example.com/", callback)
        onChrome.onGeolocationPermissionsShowPrompt("https://other.example.com/", callback)
        shadowOf(RuntimeEnvironment.getApplication()).denyPermissions(Manifest.permission.ACCESS_COARSE_LOCATION)
        onChrome.onGeolocationPermissionsShowPrompt("https://alerts.example.com/", callback)
        assertEquals(
            listOf(
                Triple("https://alerts.example.com/", false, false),
                Triple("https://alerts.example.com/", true, false),
                Triple("https://other.example.com/", false, false),
                Triple("https://alerts.example.com/", false, false),
            ),
            answers,
        )
    }

    @Test
    fun `the four JS dialogs are cancelled`() {
        val calls = listOf<(JsResult) -> Boolean>(
            { chrome.onJsAlert(view, "u", "m", it) },
            { chrome.onJsConfirm(view, "u", "m", it) },
            { chrome.onJsPrompt(view, "u", "m", "d", it as JsPromptResult) },
            { chrome.onJsBeforeUnload(view, "u", "m", it) },
        )
        for (call in calls) {
            val result = Shadow.newInstanceOf(JsPromptResult::class.java)
            assertTrue(call(result))
            assertTrue(Shadow.extract<ShadowJsResult>(result).wasCancelled())
        }
    }

    @Test
    fun `main frame is locked to the overlay's scheme and host, by override and by intercept`() {
        assertFalse(client.shouldOverrideUrlLoading(view, request("https://ALERTS.example.com/next", true)))
        assertTrue(client.shouldOverrideUrlLoading(view, request("https://evil.com/", true)))
        assertTrue(client.shouldOverrideUrlLoading(view, request("http://alerts.example.com/", true)))
        assertNull(client.shouldInterceptRequest(view, request("https://alerts.example.com/next", true)))
        val blocked = client.shouldInterceptRequest(view, request("https://evil.com/form", true, method = "POST"))
        assertNotNull(blocked)
        assertEquals(403, blocked!!.statusCode)
        assertNull(client.shouldInterceptRequest(view, request("about:blank", true)))
    }

    @Test
    fun `the page-finished hook hears the overlay page, not about blank (SWIRL-358)`() {
        var finished = 0
        val hooked = WebView(context).also { configureOverlayWebView(it, origin, shareLocation = false, onGone = {}, onLoadFailed = {}, onPageFinished = { finished++ }) }
        val hookedClient = shadowOf(hooked).webViewClient
        hookedClient.onPageFinished(hooked, OVERLAY_BLANK)
        assertEquals(0, finished)
        hookedClient.onPageFinished(hooked, "https://alerts.example.com/w")
        assertEquals(1, finished)
        // Without a hook nothing happens.
        client.onPageFinished(view, "https://alerts.example.com/w")
    }

    @Test
    fun `after the renderer is gone the client no longer loads or reports (SWIRL-358)`() {
        var finished = 0
        var gone = 0
        val dying = WebView(context).also { configureOverlayWebView(it, origin, shareLocation = false, onGone = { gone++ }, onLoadFailed = { loadFailures++ }, onPageFinished = { finished++ }) }
        val dyingClient = shadowOf(dying).webViewClient
        val detail = object : android.webkit.RenderProcessGoneDetail() {
            override fun didCrash() = true
            override fun rendererPriorityAtExit() = 0
        }
        assertTrue(dyingClient.onRenderProcessGone(dying, detail))
        assertEquals(1, gone)
        dyingClient.onReceivedError(dying, request("https://alerts.example.com/", true), TestWebResourceError(WebViewClient.ERROR_HOST_LOOKUP))
        dyingClient.onPageFinished(dying, "https://alerts.example.com/w")
        assertEquals(0, loadFailures)
        assertEquals(0, finished)
        assertNull(shadowOf(dying).lastLoadedUrl)
    }

    @Test
    fun `subframes and subresources are not blocked`() {
        assertFalse(client.shouldOverrideUrlLoading(view, request("https://player.example.net/embed", false)))
        assertNull(client.shouldInterceptRequest(view, request("https://cdn.example.net/app.js", false)))
    }

    @Test
    fun `a main-frame load error or 5xx shows about blank and reports a failure`() {
        client.onReceivedError(view, request("https://alerts.example.com/", true), TestWebResourceError(WebViewClient.ERROR_HOST_LOOKUP))
        assertEquals(OVERLAY_BLANK, shadowOf(view).lastLoadedUrl)
        assertEquals(1, loadFailures)
        view.loadUrl("https://alerts.example.com/")
        client.onReceivedHttpError(view, request("https://alerts.example.com/", true), WebResourceResponse("text/html", "utf-8", 503, "Unavailable", emptyMap(), null))
        assertEquals(OVERLAY_BLANK, shadowOf(view).lastLoadedUrl)
        assertEquals(2, loadFailures)
    }

    @Test
    fun `a subframe error or a main-frame 404 changes nothing`() {
        view.loadUrl("https://alerts.example.com/")
        client.onReceivedError(view, request("https://player.example.net/embed", false), TestWebResourceError(WebViewClient.ERROR_CONNECT))
        client.onReceivedHttpError(view, request("https://player.example.net/embed", false), WebResourceResponse("text/html", "utf-8", 502, "Bad gateway", emptyMap(), null))
        client.onReceivedHttpError(view, request("https://alerts.example.com/", true), WebResourceResponse("text/html", "utf-8", 404, "Not found", emptyMap(), null))
        assertEquals("https://alerts.example.com/", shadowOf(view).lastLoadedUrl)
        assertEquals(0, loadFailures)
    }

    @Test
    fun `a stop loads about blank, a start the overlay again`() {
        val url = "https://alerts.example.com/w?token=t"
        val host = OverlayHostView(context, url)
        val owner = object : LifecycleOwner {
            val registry = LifecycleRegistry(this)
            override val lifecycle: Lifecycle get() = registry
        }
        owner.registry.currentState = Lifecycle.State.RESUMED
        // Added to a resumed screen: ON_START comes at once, that is the first load.
        owner.registry.addObserver(host)
        assertEquals(url, shadowOf(host).lastLoadedUrl)
        assertTrue(host.started)
        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_STOP)
        assertEquals(OVERLAY_BLANK, shadowOf(host).lastLoadedUrl)
        assertFalse(host.started)
        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_START)
        assertEquals(url, shadowOf(host).lastLoadedUrl)
    }

    @Test
    fun `only a real sign-out forgets the overlays`() {
        assertTrue(signedOutNow(AuthState.SignedIn(null), AuthState.SignedOut, hasOverlays = false))
        assertFalse(signedOutNow(AuthState.Initializing, AuthState.SignedOut, hasOverlays = false))
        assertFalse(signedOutNow(null, AuthState.SignedOut, hasOverlays = false))
        assertFalse(signedOutNow(AuthState.SignedOut, AuthState.SignedOut, hasOverlays = false))
        assertFalse(signedOutNow(AuthState.SignedIn(null), AuthState.SignedIn(null), hasOverlays = true))
        // Signed out while the app was dead: the list of the last account is still there.
        assertTrue(signedOutNow(AuthState.Initializing, AuthState.SignedOut, hasOverlays = true))
        assertFalse(signedOutNow(AuthState.Initializing, AuthState.SignedIn(null), hasOverlays = true))
    }

    @Test
    fun `sign-out clears the overlay list and the web data`() {
        val prefs = OverlayPrefs.inMemory(listOf(Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, true)))
        var webDataCleared = false
        forgetOverlays(prefs) { webDataCleared = true }
        assertEquals(emptyList<Overlay>(), prefs.state.value)
        assertTrue(webDataCleared)
    }

    @Test
    fun `sign-out stops the stream page before the web data is cleared (SWIRL-358)`() {
        val prefs = OverlayPrefs.inMemory(listOf(Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, true, inStream = true)))
        val steps = mutableListOf<String>()
        forgetOverlays(prefs, stopStreamPage = { steps += "stop page with ${prefs.state.value.size} overlays" }, clearWebData = { steps += "clear" })
        assertEquals(listOf("stop page with 1 overlays", "clear"), steps)
    }
}
