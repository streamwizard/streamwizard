package com.streamwizard.irl.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.view.ViewGroup
import android.webkit.WebView
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.media.gl.overlayFitRect
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop

/**
 * One web overlay (SWIRL-62): a transparent WebView that shows the page at exactly the overlay's
 * width x height in CSS pixels, scaled and placed in [modifier]'s area (the video frame) at its
 * placement ([placementRect], SWIRL-65; none: fitted and centred). Phone only, never in the
 * stream. It takes no input or focus; the caller puts it below the camera's gesture layer. A
 * crashed renderer rebuilds it, at most [MAX_RESTARTS] times per minute; then it stays off for
 * this screen visit. A page that fails to load is retried every [LOAD_RETRY_MS] (not counted as
 * a crash). Its sound follows the overlay's sound rule, the tap going into [mix] (SWIRL-363).
 */
@Composable
internal fun OverlayWebView(overlay: Overlay, mix: OverlayStreamMix?, modifier: Modifier = Modifier) {
    val origin = remember(overlay.url) { allowedOverlayOrigin(overlay.url, BuildConfig.DEBUG) } ?: return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val restarts = remember { ArrayDeque<Long>() }
    var generation by remember { mutableIntStateOf(0) }
    var gaveUp by remember { mutableStateOf(false) }
    // The generation whose page failed to load; -1: none. Leaving composition cancels the pending retry.
    var failedGeneration by remember { mutableIntStateOf(-1) }
    LaunchedEffect(failedGeneration) {
        if (failedGeneration < 0) return@LaunchedEffect
        delay(LOAD_RETRY_MS)
        // Not when a crash already rebuilt it, nor while stopped: ON_START loads the page again anyway.
        if (failedGeneration == generation && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) generation++
        failedGeneration = -1
    }
    // SWIRL-515 Refresh: a running page reloads in [update]; one that gave up gets a fresh view.
    val reloads by OverlayReloads.tick.collectAsState()
    LaunchedEffect(Unit) {
        OverlayReloads.tick.drop(1).collect {
            failedGeneration = -1
            if (gaveUp) {
                gaveUp = false
                restarts.clear()
                generation++
            }
        }
    }
    if (gaveUp) return
    // Cropped at the frame's edges, as the GL stage crops the stream (SWIRL-65: an overlay may sit half off the frame).
    BoxWithConstraints(modifier.clipToBounds(), contentAlignment = Alignment.Center) {
        // The view is [zoom] screen pixels per CSS pixel ([OverlayHostView]), whatever the screen's density.
        val fit = overlayFitRect(overlay.width, overlay.height, maxWidth / maxHeight)
        val zoom = with(LocalDensity.current) { pageZoom(maxWidth.toPx() * (fit.right - fit.left), overlay.width) }
        val (pageW, pageH) = with(LocalDensity.current) { (overlay.width * zoom).toDp() to (overlay.height * zoom).toDp() }
        // The page stays centred by its layout; the layer scales it and moves it to its place.
        val r = placementRect(overlay, maxWidth / maxHeight)
        val p = overlay.placement?.clamped() ?: OverlayPlacement()
        val scale = maxWidth * (r.right - r.left) / pageW
        val dx = maxWidth * ((r.left + r.right) / 2f - 0.5f)
        val dy = maxHeight * ((r.top + r.bottom) / 2f - 0.5f)
        // SWIRL-513: turned and scaled about the centre of what the crop leaves, in fractions of the page.
        val ox = (p.cropLeft + 1f - p.cropRight) / 2f
        val oy = (p.cropTop + 1f - p.cropBottom) / 2f
        val crop = CropShape(p.cropLeft, p.cropTop, p.cropRight, p.cropBottom)
        // The location switch (geolocation setting and chrome client) and the zoom are fixed per view: a change rebuilds it.
        key(overlay.url, overlay.shareLocation, zoom, generation) {
            val thisGeneration = generation
            AndroidView(
                factory = { ctx ->
                    OverlayHostView(ctx, overlay.url, zoom).also { view ->
                        view.reloadTick = reloads
                        val onGone: () -> Unit = {
                            // The dead view must not get lifecycle calls until it is released.
                            lifecycle.removeObserver(view)
                            val now = SystemClock.elapsedRealtime()
                            if (restartAllowed(restarts, now)) {
                                restarts.addLast(now)
                                generation++
                            } else {
                                gaveUp = true
                            }
                        }
                        // The about:blank of a stop is no failure.
                        view.sound = configureOverlayWebView(view, origin, overlay.shareLocation, onGone, onLoadFailed = { if (view.started) failedGeneration = thisGeneration }, mix = mix)
                        // Delivers ON_START at once to a started screen: that is the first load.
                        lifecycle.addObserver(view)
                    }
                },
                // shortcut: a full, busy page shown under about a quarter size in the bottom right corner can still pass the tile
                // memory (WebView counts the view's pixels left on the screen); lower the zoom for small placements if that shows
                modifier = Modifier.requiredSize(pageW, pageH).graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    transformOrigin = TransformOrigin(ox, oy)
                    // Scaling about (ox, oy) instead of the page's centre shifts it: moved back here.
                    translationX = dx.toPx() + (scale - 1f) * (ox - 0.5f) * size.width
                    translationY = dy.toPx() + (scale - 1f) * (oy - 0.5f) * size.height
                    rotationZ = p.rotation
                    alpha = p.opacity
                    shape = crop
                    clip = crop.cuts
                },
                // Volume and mute change here, never by a rebuild. The first run comes before the page's scripts run (loads are asynchronous).
                update = {
                    applyOverlaySound(it, it.sound, overlay)
                    if (it.reloadTick != reloads) {
                        it.reloadTick = reloads
                        it.reloadPage()
                    }
                },
                onRelease = {
                    lifecycle.removeObserver(it)
                    it.sound?.close()
                    it.destroy()
                },
            )
        }
    }
}

/** The part of the page a crop leaves (SWIRL-513), each edge cut by a fraction of the page. */
private data class CropShape(val left: Float, val top: Float, val right: Float, val bottom: Float) : Shape {
    val cuts = left > 0f || top > 0f || right > 0f || bottom > 0f

    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) =
        Outline.Rectangle(Rect(size.width * left, size.height * top, size.width * (1f - right), size.height * (1f - bottom)))
}

/**
 * Screen pixels per CSS pixel for a page [pageWidth] wide whose fitted width is [fittedPx]: whole,
 * 1 to 4 (Chromium's page scale ends at 5), so a small page is not blown up blurry. Up from x.4:
 * 720p in a 1080p frame (1.5) is not on the edge, where a pixel less would rebuild the page.
 */
internal fun pageZoom(fittedPx: Float, pageWidth: Int): Int = (fittedPx / pageWidth.coerceAtLeast(1) + 0.1f).roundToInt().coerceIn(1, 4)

/** Every viewport tag of the main page, also one added or changed later, as `width=device-width`: the page gets its own width in CSS pixels, as in the stream. */
private const val VIEWPORT_SCRIPT = """
if (window === window.top) {
  const want = "width=device-width";
  const fix = () => document.querySelectorAll('meta[name="viewport" i]').forEach((m) => { if (m.content !== want) m.content = want; });
  new MutationObserver(fix).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["content", "name"] });
}"""

/** A new renderer may start when fewer than [MAX_RESTARTS] started in the last [RESTART_WINDOW_MS]; drops older entries. */
internal fun restartAllowed(restarts: ArrayDeque<Long>, now: Long): Boolean {
    while (restarts.isNotEmpty() && now - restarts.first() >= RESTART_WINDOW_MS) restarts.removeFirst()
    return restarts.size < MAX_RESTARTS
}

internal const val MAX_RESTARTS = 3
internal const val RESTART_WINDOW_MS = 60_000L
internal const val LOAD_RETRY_MS = 20_000L

/**
 * The overlay's WebView, following the screen's lifecycle. [url] loads on start; a stop loads
 * `about:blank`, because [onPause] leaves scripts, timers and sockets running, and Compose
 * recomposes nothing while the screen is stopped.
 */
@SuppressLint("ViewConstructor")
internal class OverlayHostView(context: Context, private val url: String, zoom: Int = 1) : WebView(context), DefaultLifecycleObserver {
    init {
        // With WRAP_CONTENT (AndroidView's default) the page gets a zero layout height: 100vh and inset: 0 collapse.
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        // SWIRL-513: 100 % is one screen pixel per CSS pixel. At the screen's density a 1920 x 1080 page is
        // 5400 x 3038 on the S24: over WebView's tile memory near the frame's edges, and parts stay undrawn.
        setInitialScale(100 * zoom)
        // With any other viewport tag than device-width Chromium leaves the scale out of the page's width: 683 instead of 1920 px.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(this, VIEWPORT_SCRIPT, setOf("*"))
        }
    }

    var started = false
        private set

    /** Set once by [configureOverlayWebView]. */
    var sound: OverlayGainLink<*>? = null

    /** The [OverlayReloads] tick this view's page was last loaded for. */
    var reloadTick = 0

    /** Refresh (SWIRL-515): the page again; while stopped it stays blank, the next start loads it. */
    fun reloadPage() {
        if (started) loadUrl(url)
    }

    override fun onStart(owner: LifecycleOwner) {
        started = true
        // A new view starts muted (installOverlaySound); after that the last update's mute stays across loads.
        loadUrl(url)
    }

    override fun onResume(owner: LifecycleOwner) = onResume()

    override fun onPause(owner: LifecycleOwner) = onPause()

    override fun onStop(owner: LifecycleOwner) {
        started = false
        loadUrl(OVERLAY_BLANK)
    }
}
