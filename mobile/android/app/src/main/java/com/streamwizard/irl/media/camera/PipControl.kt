package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.overlay.OverlayPlacement
import java.util.concurrent.Executor
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Picture-in-picture for the screens (SWIRL-347): [on] is the switch for this app run (the saved
 * one until heat or a camera failure turns it off; neither changes the saved choice), [active]
 * whether the small camera is in the stream right now, [mixedPreview] whether the GL stage draws
 * the preview (SWIRL-403: whenever an encoder runs; else the main camera's own). [message]: why PiP is not active
 * although on, or why it went off.
 */
data class PipState(
    val availability: PipAvailability = PipAvailability.CHECKING,
    /** The stream's format rules PiP out ([pipFormatReason]). */
    val formatReason: String? = null,
    val settings: PipSettings = PipSettings(),
    val on: Boolean = false,
    val active: Boolean = false,
    val mixedPreview: Boolean = false,
    /** Heat at CRITICAL: no small camera (SWIRL-350). */
    val tooHot: Boolean = false,
    val message: String? = null,
) {
    /** Why PiP cannot be turned on on this phone at this format; null: it can. */
    val reason: String? get() = availability.reason ?: formatReason
    val available: Boolean get() = reason == null
}

/** The pipeline side of [PipControl]. */
interface PipPort {
    /** Before PiP goes on: the main camera onto [pair]'s back camera (a lens switch, queued on the switch thread). */
    fun prepareMain(pair: PipPair)

    /** Switch thread: PiP on or off in the running stream (off: the main camera keeps running). */
    fun applyPip(on: Boolean)

    /** Any thread: the next frame uses [layout]. */
    fun applyLayout(layout: PipLayout)
}

/**
 * The PiP switch, swap, place and look (saved), the phone's support ([PipAvailability], read
 * once on [exec]), the stream format's limit and heat (off at CRITICAL). Changes reach the stream through
 * [port]: on/off on [exec] (the pipeline's camera-switch thread, after any queued lens switch),
 * layout at once.
 */
class PipControl(
    private val store: PipSettingsStore,
    private val exec: Executor,
    readAvailability: () -> PipAvailability,
    private val log: (String) -> Unit = {},
) {
    private val _state = MutableStateFlow(store.load().let { PipState(settings = it, on = it.enabled) })
    val state: StateFlow<PipState> = _state.asStateFlow()

    /** Set once by the pipeline that owns this control, before any call. */
    lateinit var port: PipPort

    /** Heat turned PiP off (its banner note shows while that heat lasts). */
    @Volatile private var heatDropped = false

    init {
        exec.execute {
            val a = runCatching(readAvailability).getOrElse { PipAvailability(null, PipAvailability.NO_PAIR) }
            log("pip: ${a.pair ?: a.reason}")
            _state.update { it.copy(availability = a) }
        }
    }

    /** Whether the stream should run with PiP now, and on which pair. */
    val wanted: PipPair? get() = _state.value.takeIf { it.on && !it.tooHot && it.formatReason == null }?.availability?.pair

    fun setEnabled(on: Boolean) {
        val st = _state.value
        val pair = st.availability.pair
        if (on && (pair == null || st.reason != null)) {
            _state.update { it.copy(message = it.reason) }
            return
        }
        if (on && st.tooHot) {
            _state.update { it.copy(message = TOO_HOT) }
            return
        }
        save { it.copy(enabled = on) }
        _state.update { it.copy(on = on, message = null) }
        if (on && pair != null) port.prepareMain(pair)
        exec.execute { port.applyPip(on) }
    }

    /** The other camera big; at once, no camera reopen. */
    fun swap() = changeLayout { it.copy(frontBig = !it.frontBig) }

    /** The small picture's place and look (SWIRL-514), at once; [save] false while a finger still moves it. */
    fun setLook(look: PipLook, save: Boolean = true) = changeLayout(persist = save) { it.copy(look = look.clamped()) }

    /** Only the place (a canvas drag): the shape and border stay as they are now, whatever the caller last saw. */
    fun setPlacement(placement: OverlayPlacement, save: Boolean = true) =
        changeLayout(persist = save) { it.copy(look = it.look.copy(placement = placement).clamped()) }

    /** A custom border colour was used (SWIRL-515): first in the recent colours, saved. */
    fun rememberColour(argb: Long) = save { it.withRecentColour(argb) }

    /** Saves the look as it is now (the end of a slider that previewed with `save = false`). */
    fun saveLook() = save { it }

    /** Settings reset (SWIRL-126): the defaults in memory too, PiP off in a running stream. */
    fun resetSaved() {
        store.save(PipSettings())
        _state.update { it.copy(settings = PipSettings(), on = false, message = null) }
        port.applyLayout(PipSettings().layout)
        exec.execute { port.applyPip(false) }
    }

    /** The stream format of the next start (the pipeline's `setVideoFormat`). */
    fun setFormat(fps: Int, size: VideoSize) {
        _state.update { it.copy(formatReason = pipFormatReason(fps, size)) }
    }

    /** The pipeline: the small camera runs in the stream ([active]) or not, and why not. */
    fun onActive(active: Boolean, message: String? = null) {
        _state.update { it.copy(active = active, message = if (active) null else message ?: it.message) }
    }

    /** The pipeline: the preview shows the mixed picture or the main camera's own. */
    fun onPreview(mixed: Boolean) {
        _state.update { it.copy(mixedPreview = mixed) }
    }

    /**
     * The pipeline: PiP must not come back with the next restart ([message] says why; a main
     * camera fault while two cameras ran). The saved choice stays; the streamer may turn it on again.
     */
    fun turnOff(message: String) {
        log("pip: $message")
        _state.update { it.copy(on = false, message = message) }
    }

    /**
     * The power protection's heat (main thread): [tooHot] (CRITICAL) turns the small camera off.
     * Returns the note for the heat banner while heat keeps a PiP that ran off, else null.
     */
    fun onHeat(tooHot: Boolean): String? {
        val before = _state.value
        if (tooHot != before.tooHot) {
            log("pip: too hot $tooHot")
            _state.update { it.copy(tooHot = tooHot, message = it.message.takeUnless { m -> !tooHot && m == TOO_HOT }) }
            if (!tooHot) heatDropped = false
            if (tooHot && before.on) {
                heatDropped = true
                _state.update { it.copy(on = false, message = TOO_HOT) }
                exec.execute { port.applyPip(false) }
            }
        }
        return HEAT_NOTE.takeIf { tooHot && heatDropped }
    }

    private fun changeLayout(persist: Boolean = true, change: (PipSettings) -> PipSettings) {
        if (persist) save(change) else _state.update { it.copy(settings = change(it.settings)) }
        port.applyLayout(_state.value.settings.layout)
    }

    private fun save(change: (PipSettings) -> PipSettings) {
        _state.update { it.copy(settings = change(it.settings)) }
        store.save(_state.value.settings)
    }

    companion object {
        const val TOO_HOT = "Phone too hot for two cameras"
        const val HEAT_NOTE = "Second camera off."
    }
}
