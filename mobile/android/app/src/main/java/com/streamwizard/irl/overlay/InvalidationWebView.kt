package com.streamwizard.irl.overlay

import android.content.Context
import android.graphics.Rect
import android.webkit.WebView

/**
 * The stream overlays' WebView (SWIRL-476 switch 8, default since SWIRL-499): a WebView that tells [onInvalidate] each time the
 * page asks for a redraw. Chromium asks through `postInvalidateOnAnimation` (or an `invalidate` variant) on
 * its container view, which is this view; detached, those calls do nothing else, so they are
 * caught here. Behaviour is otherwise the plain WebView's.
 */
internal open class InvalidationWebView(context: Context) : WebView(context) {
    @Volatile var onInvalidate: (() -> Unit)? = null

    override fun invalidate() {
        onInvalidate?.invoke()
        super.invalidate()
    }

    override fun postInvalidate() {
        onInvalidate?.invoke()
        super.postInvalidate()
    }

    override fun postInvalidateOnAnimation() {
        onInvalidate?.invoke()
        super.postInvalidateOnAnimation()
    }

    @Deprecated("View API", ReplaceWith("invalidate()"))
    override fun invalidate(dirty: Rect) {
        onInvalidate?.invoke()
        @Suppress("DEPRECATION")
        super.invalidate(dirty)
    }

    @Deprecated("View API", ReplaceWith("invalidate()"))
    override fun invalidate(l: Int, t: Int, r: Int, b: Int) {
        onInvalidate?.invoke()
        @Suppress("DEPRECATION")
        super.invalidate(l, t, r, b)
    }

    override fun postInvalidate(left: Int, top: Int, right: Int, bottom: Int) {
        onInvalidate?.invoke()
        super.postInvalidate(left, top, right, bottom)
    }

    override fun postInvalidateDelayed(delayMilliseconds: Long) {
        onInvalidate?.invoke()
        super.postInvalidateDelayed(delayMilliseconds)
    }

    override fun postInvalidateDelayed(delayMilliseconds: Long, left: Int, top: Int, right: Int, bottom: Int) {
        onInvalidate?.invoke()
        super.postInvalidateDelayed(delayMilliseconds, left, top, right, bottom)
    }

    override fun postInvalidateOnAnimation(left: Int, top: Int, right: Int, bottom: Int) {
        onInvalidate?.invoke()
        super.postInvalidateOnAnimation(left, top, right, bottom)
    }
}
