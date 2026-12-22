package com.streamwizard.irl.overlay

import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.streamwizard.irl.R
import com.streamwizard.irl.media.audio.OverlayStreamMix

/*
 * An overlay's sound (SWIRL-359, SWIRL-363): the native mute, a volume the page cannot see
 * (applied by res/raw/overlay_gain.js in every frame), and the tap that sends the page's Web
 * Audio as PCM into the stream audio ([OverlayStreamMix]).
 */

/** The JS object name the gain script finds in each frame. */
private const val BRIDGE = "swOverlaySound"

/** The string messages the app reads: a frame starting (or still there), and a frame going away. */
private const val HELLO = "hello"
private const val BYE = "bye"

/** Slider 0..1 to the gain the page gets: squared, a simple loudness taper. */
internal fun overlayGain(volume: Float): Float = volume.coerceIn(0f, 1f).let { it * it }

/**
 * The phone plays the overlay (not natively muted): not muted or at volume 0, and not "Only
 * viewers", earbuds or not. Without earbuds it plays on the speaker and the mic hears it.
 */
internal fun overlayLocalPlays(overlay: Overlay): Boolean {
    val off = overlay.muted || overlay.volume <= 0f
    return !off && overlay.soundMode != OverlaySoundMode.STREAM_ONLY
}

/** The page's sound goes into the stream audio. */
internal fun overlayTapOn(overlay: Overlay): Boolean =
    !overlay.muted && overlay.streamVolume > 0f && overlay.soundMode != OverlaySoundMode.MIC_ONLY

/**
 * The frames that said hello, each answered with the current [gain] and tap state ("tap:1" /
 * "tap:0") and sent every change. A frame's PCM goes to [mix] while [tap] is on, only from frames
 * that said hello. [P] is a frame's reply proxy (a type parameter so the bookkeeping runs without
 * a WebView); one proxy per frame. [mix] null: no tap. UI thread only: WebView calls the listener there.
 */
internal class OverlayGainLink<P : Any>(private val mix: OverlayStreamMix? = null, private val post: (P, String) -> Unit) {
    private var main: P? = null
    private val frames = LinkedHashSet<P>()
    var gain = 0f
        private set
    var tap = false
        private set
    private var streamGain = 0f

    /**
     * A frame started, or (after each gain change) is still there. Another main frame means a new
     * page: the earlier frames are gone.
     */
    fun hello(frame: P, mainFrame: Boolean) {
        if (mainFrame) {
            if (main != null && main != frame) dropAll()
            main = frame
        } else {
            // A repeated hello makes the frame the newest, so the cap drops dead frames first.
            frames.remove(frame)
            frames.add(frame)
            // Backstop for frames that left without a bye: the oldest go first.
            if (frames.size > MAX_FRAMES) frames.first().let { frames.remove(it); mix?.remove(it) }
        }
        send(frame, gain.toString())
        send(frame, tapMessage())
    }

    /** [frame] said bye (its page is hiding); a frame can only drop itself, the main frame's page takes its frames along. */
    fun bye(frame: P) {
        if (frame == main) {
            dropAll()
        } else {
            frames.remove(frame)
            mix?.remove(frame)
        }
    }

    fun setGain(value: Float) {
        if (value == gain) return
        gain = value
        broadcast(value.toString())
    }

    /** Tap [on] at [streamGain] (already on the squared curve); off drops the queued sound at once. */
    fun setTap(on: Boolean, streamGain: Float) {
        this.streamGain = streamGain
        val next = on && mix != null
        if (next == tap) return
        tap = next
        if (!next) forget()
        broadcast(tapMessage())
    }

    /** A PCM message from [frame]: dropped unless the tap is on and the frame said hello. */
    fun pcm(frame: P, message: ByteArray) {
        if (tap && (frame == main || frame in frames)) mix?.push(frame, streamGain, message)
    }

    /** The view is going: its sound leaves the stream. */
    fun close() = dropAll()

    private fun tapMessage() = if (tap) "tap:1" else "tap:0"

    private fun broadcast(message: String) {
        main?.let { send(it, message) }
        frames.removeAll { frame -> !send(frame, message).also { ok -> if (!ok) mix?.remove(frame) } }
    }

    private fun forget() {
        main?.let { mix?.remove(it) }
        frames.forEach { mix?.remove(it) }
    }

    private fun dropAll() {
        forget()
        main = null
        frames.clear()
    }

    private fun send(frame: P, message: String) = runCatching { post(frame, message) }.isSuccess

    companion object {
        /** Frames kept beside the main one. */
        const val MAX_FRAMES = 64
    }
}

/**
 * Mutes [view] at once (before any page loads). When the WebView can also scale the page's
 * volume, injects the gain script and its listener and returns the link; else null: the overlay
 * then stays as before SWIRL-359 (a gesture is needed to play, so it is silent). The tap needs
 * binary web messages too; without them (or without [mix]) the page is told "tap:0".
 */
internal fun installOverlaySound(view: WebView, mix: OverlayStreamMix?): OverlayGainLink<JavaScriptReplyProxy>? {
    muteOverlay(view)
    val full = listOf(WebViewFeature.MUTE_AUDIO, WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER)
        .all(WebViewFeature::isFeatureSupported)
    if (!full) return null
    val binary = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
    val link = OverlayGainLink<JavaScriptReplyProxy>(mix.takeIf { binary }) { proxy, text -> proxy.postMessage(text) }
    // The page's messages are untrusted: only the exact strings "hello" and "bye" are read (a frame
    // can only drop itself), and binary ones only as PCM blocks the mix validates.
    WebViewCompat.addWebMessageListener(view, BRIDGE, setOf("*")) { _, message, _, isMainFrame, proxy ->
        when {
            message.type == WebMessageCompat.TYPE_ARRAY_BUFFER -> if (binary) link.pcm(proxy, message.arrayBuffer)
            message.type != WebMessageCompat.TYPE_STRING -> Unit
            message.data == HELLO -> link.hello(proxy, isMainFrame)
            message.data == BYE -> link.bye(proxy)
        }
    }
    val script = view.resources.openRawResource(R.raw.overlay_gain).bufferedReader().use { it.readText() }
    WebViewCompat.addDocumentStartJavaScript(view, script, setOf("*"))
    return link
}

/** Native mute now, where the WebView supports it. */
internal fun muteOverlay(view: WebView) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(view, true)
}

/** The native mute (![overlayLocalPlays]); the volume and the tap go to every frame. */
internal fun applyOverlaySound(view: WebView, link: OverlayGainLink<*>?, overlay: Overlay) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(view, !overlayLocalPlays(overlay))
    link?.setGain(overlayGain(overlay.volume))
    link?.setTap(overlayTapOn(overlay), overlayGain(overlay.streamVolume))
}
