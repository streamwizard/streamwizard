package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.visibleRect

/**
 * The small picture of the mixed preview (SWIRL-347): the preview shows the stream's picture, so
 * this area lies on the drawn small picture; a tap on it swaps the two.
 */
@Composable
internal fun LivePipArea(layout: PipLayout, onSwap: () -> Unit, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier) {
        // shortcut: the tap area ignores the PiP's turn; turn it as the canvas's hit test does if taps miss.
        val aspect = if (maxHeight.value > 0f) maxWidth / maxHeight else 16f / 9f
        val r = visibleRect(pipOverlay(layout.look, aspect), aspect)
        Box(
            Modifier.offset(maxWidth * r.left, maxHeight * r.top)
                .size(maxWidth * (r.right - r.left), maxHeight * (r.bottom - r.top))
                .clickable(onClickLabel = "Swap the two cameras", onClick = onSwap),
        )
    }
}

/**
 * The rail's PiP button. None on a phone without a camera pair: its rail stays as it was (Settings
 * says why). Checked only while PiP can run: a saved "on" that the format rules out shows greyed
 * and off, as the stream runs.
 */
internal fun pipButton(state: PipState, setEnabled: (Boolean) -> Unit): PipButton? =
    if (state.availability.pair == null) {
        null
    } else {
        PipButton(on = state.on && state.reason == null, swaps = state.active, reason = state.reason, onClick = { setEnabled(!state.on) })
    }

/**
 * [camera] for the live screen while the small camera runs (SWIRL-347): a flip (rail button or
 * double tap) swaps the pictures, a lens choice does nothing, so the main camera stays the back
 * camera. Not by the switch alone: a PiP that is on but not running (format, a camera that did
 * not open) would leave the flip dead.
 */
@Composable
internal fun rememberPipCamera(camera: CameraControl, pip: PipControl?, state: PipState): CameraControl =
    remember(camera, pip, state.active) { pipCamera(camera, pip, state.active) }

internal fun pipCamera(camera: CameraControl, pip: PipControl?, smallCameraRuns: Boolean): CameraControl =
    if (pip == null || !smallCameraRuns) {
        camera
    } else {
        object : CameraControl by camera {
            override fun flip() = pip.swap()

            override fun selectLens(key: String) = Unit
        }
    }
