package com.streamwizard.irl.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.stream.LocationLog
import java.net.URI
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/*
 * The locked-down WebView setup of a web overlay (SWIRL-62). Logs only the host: the URL is a
 * credential.
 */

private const val TAG = "OverlayWebView"
internal const val OVERLAY_BLANK = "about:blank"

// Desktop UA for OBS browser-source parity: a mobile UA makes responsive pages render another DOM.
private const val DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

/**
 * chrome://inspect from a PC for every WebView in the process (SWIRL-386). Kept in memory only, so
 * a release build starts with it off on every app start; debug builds start with it on.
 */
internal class OverlayWebDebugging(startOn: Boolean, private val apply: (Boolean) -> Unit = WebView::setWebContentsDebuggingEnabled) {
    private val on = MutableStateFlow(startOn)
    val state: StateFlow<Boolean> = on
    // The static call starts the WebView engine, which throws with no provider (or one mid-update).
    fun set(value: Boolean) {
        if (value != on.value && runCatching { apply(value) }.isSuccess) on.value = value
    }

    /** A new activity start in a release build: off again, also when a stream kept the process alive. */
    fun resetOnStart(debug: Boolean) {
        if (!debug) set(false)
    }
}

internal val overlayWebDebugging = OverlayWebDebugging(startOn = BuildConfig.DEBUG)

/**
 * Settings and clients of an overlay WebView: no file or content access, no mixed content, no
 * permissions (except location for [origin] alone, while its switch is on: SWIRL-387), no JS
 * dialogs, the main frame locked to [origin]. [onGone]: the renderer died (the
 * view is dead, rebuild it). [onLoadFailed]: the page failed to load; the view already shows
 * `about:blank` instead of the default error page, which would draw the URL. [onPageFinished]:
 * the overlay page (not `about:blank`) finished loading (SWIRL-358, the stream overlay's shim).
 * Returns the sound link ([installOverlaySound], its tap into [mix]); the view starts muted.
 * [shareLocation] (SWIRL-387): geolocation for [origin] only, while the app holds a location permission.
 */
@SuppressLint("SetJavaScriptEnabled")
internal fun configureOverlayWebView(
    view: WebView,
    origin: OverlayOrigin,
    shareLocation: Boolean,
    onGone: () -> Unit,
    onLoadFailed: () -> Unit,
    onPageFinished: ((WebView) -> Unit)? = null,
    mix: OverlayStreamMix? = null,
): OverlayGainLink<*>? = with(view) {
    WebView.setWebContentsDebuggingEnabled(overlayWebDebugging.state.value)
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    settings.safeBrowsingEnabled = true
    @Suppress("DEPRECATION")
    settings.setGeolocationEnabled(shareLocation)
    val sound = installOverlaySound(this, mix)
    // Autoplay only where the app controls the sound (native mute and volume); else no sound at all.
    settings.mediaPlaybackRequiresUserGesture = sound == null
    settings.userAgentString = DESKTOP_UA
    // The phone's font size must not change the overlay's layout.
    settings.textZoom = 100
    setBackgroundColor(Color.TRANSPARENT)
    isVerticalScrollBarEnabled = false
    isHorizontalScrollBarEnabled = false
    isFocusable = false
    isFocusableInTouchMode = false
    descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    webViewClient = OverlayClient(origin, onGone, onLoadFailed, onPageFinished)
    webChromeClient = OverlayChromeClient(origin, shareLocation, context.applicationContext)
    sound
}

/**
 * A sign-out seen while running, or one that happened while the app was dead (a start without a
 * session that still [hasOverlays]). A plain start without a session must not load the WebView engine.
 */
internal fun signedOutNow(previous: AuthState?, current: AuthState, hasOverlays: Boolean): Boolean =
    current == AuthState.SignedOut && (previous is AuthState.SignedIn || hasOverlays)

/**
 * Sign-out: the next account must not see this one's overlays, nor the pages' logins and storage.
 * [stopStreamPage] first (SWIRL-358): a page still running could write cookies or storage back.
 * [resetLayouts]: this account's layouts go too (SWIRL-65, [OverlayLayouts.reset]).
 */
internal fun forgetOverlays(prefs: OverlayPrefs, stopStreamPage: () -> Unit = {}, resetLayouts: () -> Unit = {}, clearWebData: () -> Unit = ::clearOverlayWebData) {
    stopStreamPage()
    prefs.update { emptyList() }
    resetLayouts()
    clearWebData()
}

/** Cookies and storage of every overlay page; log-out and Settings > Overlays > Advanced (SWIRL-389). */
internal fun clearOverlayWebData() {
    // No WebView installed (or it is updating): nothing of it to clear, and sign-out must not crash.
    runCatching {
        // flush: else Chromium writes the removal to disk up to ~30 s later, and a killed app keeps the logins.
        CookieManager.getInstance().removeAllCookies { CookieManager.getInstance().flush() }
        WebStorage.getInstance().deleteAllData()
    }
}

private class OverlayClient(
    private val origin: OverlayOrigin,
    private val onGone: () -> Unit,
    private val onLoadFailed: () -> Unit,
    private val onPageFinished: ((WebView) -> Unit)?,
) : WebViewClient() {
    /** The renderer died: the view is dead, so no more loads or callbacks from here (only blocking stays). */
    private var gone = false

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val allowed = origin.allows(request.url.scheme, request.url.host)
        if (!allowed) Log.w(TAG, "blocked navigation from ${origin.host} to ${request.url.host}")
        return !allowed
    }

    // Also POST navigations (a form post), which skip shouldOverrideUrlLoading. Off the main thread: only immutable values here.
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (!request.isForMainFrame || request.url.toString() == OVERLAY_BLANK || origin.allows(request.url.scheme, request.url.host)) return null
        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), null)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) failed(view, "error ${error.errorCode}")
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame && response.statusCode >= 500) failed(view, "HTTP ${response.statusCode}")
    }

    // The url is a credential: compared, never logged.
    override fun onPageFinished(view: WebView, url: String?) {
        if (!gone && url != OVERLAY_BLANK) onPageFinished?.invoke(view)
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        Log.w(TAG, "renderer gone for ${origin.host} (crashed=${detail.didCrash()})")
        gone = true
        // Only bumps Compose state: the rebuild releases (destroys) this view after the callback.
        onGone()
        return true
    }

    private fun failed(view: WebView, why: String) {
        if (gone) return
        Log.w(TAG, "overlay page on ${origin.host} failed ($why)")
        view.loadUrl(OVERLAY_BLANK)
        onLoadFailed()
    }
}

/**
 * A page's position request (SWIRL-387): only with the overlay's switch [on], from the overlay's
 * own scheme and host ([requesting] as WebView passes it, e.g. `https://host/`), and with the
 * Android permission [permitted] now.
 */
internal fun geolocationAllowed(on: Boolean, overlay: OverlayOrigin, requesting: String?, permitted: Boolean): Boolean {
    if (!on || !permitted || requesting == null) return false
    val uri = runCatching { URI(requesting) }.getOrNull() ?: return false
    return overlay.allows(uri.scheme, uri.host)
}

private class OverlayChromeClient(
    private val overlay: OverlayOrigin,
    private val shareLocation: Boolean,
    private val context: Context,
) : WebChromeClient() {
    override fun onPermissionRequest(request: PermissionRequest) = request.deny()

    // retain=false: WebView keeps no grant, so every request is checked again (switch, origin, permission).
    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
        val allowed = geolocationAllowed(shareLocation, overlay, origin, LocationLog.permissionGranted(context))
        // The overlay's host only: never the requesting origin or a position.
        if (shareLocation) Log.i(TAG, "location for ${overlay.host}: ${if (allowed) "allowed" else "denied"}")
        callback.invoke(origin, allowed, false)
    }

    // Handled: the default would copy the page's console (it can print its own URL) to logcat.
    override fun onConsoleMessage(consoleMessage: ConsoleMessage) = true

    // No native dialog over the live controls.
    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) = result.cancelled()

    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) = result.cancelled()

    override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult) = result.cancelled()

    override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult) = result.cancelled()

    private fun JsResult.cancelled(): Boolean {
        cancel()
        return true
    }
}
