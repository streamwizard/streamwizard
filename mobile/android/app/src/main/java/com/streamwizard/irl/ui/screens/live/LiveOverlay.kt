package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayWebView
import com.streamwizard.irl.overlay.phoneLayer

/**
 * The web overlays switched on for the phone (SWIRL-62), stacked in list order over the camera
 * preview, each at its placement (SWIRL-65). Phone only: nothing of this is in the stream; the overlay sent with the stream
 * (SWIRL-358) is left out here, the GL stage draws it into the preview. Goes below the gesture layer
 * (`CameraPreviewWithGestures(belowGestures = ...)`), so taps and pinches still reach the camera.
 */
@Composable
internal fun LiveOverlay(overlays: List<Overlay>, mix: OverlayStreamMix?, modifier: Modifier = Modifier) {
    val shown = overlays.phoneLayer()
    if (shown.isEmpty()) return
    Box(modifier.clipToBounds()) {
        for (overlay in shown) key(overlay.id) { OverlayWebView(overlay, mix, Modifier.matchParentSize()) }
    }
}
