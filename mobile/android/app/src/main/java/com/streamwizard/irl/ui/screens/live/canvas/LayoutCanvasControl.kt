package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.streamwizard.irl.overlay.OverlayLayouts
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayReloads
import com.streamwizard.irl.overlay.withPlacement
import com.streamwizard.irl.ui.screens.settings.OverlayEditor

/**
 * The layout canvas of the live view (SWIRL-65), owned by its view model: open or not, the
 * camera picture behind it, and the edits. Never while live: [open] refuses then, and the owner
 * calls [close] when a stream starts. While open the canvas draws every shown overlay itself,
 * so the stream overlays leave the preview ([overlayInPreview] false; the stream keeps them).
 */
class LayoutCanvasControl(
    /** Add, remove (with undo), switches: the same rules as Settings > Overlays, its own notes. */
    val editor: OverlayEditor,
    val layouts: OverlayLayouts,
    private val prefs: OverlayPrefs,
    private val isLive: () -> Boolean,
    private val overlayInPreview: (Boolean) -> Unit,
) {
    var isOpen by mutableStateOf(false)
        private set

    /** Off: a dark frame instead of the picture; the camera keeps running. On again at each [close]. */
    var cameraOn by mutableStateOf(true)

    fun open() {
        if (isOpen || isLive()) return
        isOpen = true
        overlayInPreview(false)
    }

    fun close() {
        if (!isOpen) return
        isOpen = false
        cameraOn = true
        overlayInPreview(true)
    }

    /** Refresh overlays (SWIRL-515): every overlay page loads again, on the phone and in the stream; only while open. */
    fun refresh() {
        // Also checked here: the canvas closes when a stream starts, but a tap may land before that.
        if (!isOpen || isLive()) return
        OverlayReloads.reload()
        editor.messages.show("Overlays refreshed")
    }

    /** Null, or the default: back to the fitted, centred look. */
    fun place(id: String, placement: OverlayPlacement?) = prefs.update { it.withPlacement(id, placement?.takeIf { p -> p.clamped() != OverlayPlacement() }) }

    /** Just above or below [other] (SWIRL-515, the Layers arrows), in every layout: the list order is the stacking order, bottom first. */
    fun moveNextTo(id: String, other: String, above: Boolean) = prefs.update { it.movedNextTo(id, other, above) }
}
