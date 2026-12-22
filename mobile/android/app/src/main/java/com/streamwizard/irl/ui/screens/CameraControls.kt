package com.streamwizard.irl.ui.screens

import android.view.Surface
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.ZoomMethod
import com.streamwizard.irl.media.camera.formatZoom
import com.streamwizard.irl.ui.VolumeKeyZoom
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * The camera preview with its gestures: double-tap flips front/back (SWIRL-107), pinch zooms
 * (SWIRL-108), tap focuses and long press locks focus/exposure ([CameraFocusOverlay], SWIRL-109), and
 * the zoom factor is shown on top. A new capture size (a camera switch that
 * restarted the encoder) gives a new preview surface at that size. While shown, the volume keys
 * zoom when that setting is on. [zoomPill] off: the screen shows the [ZoomPill] itself (the live
 * screen, in its top row, SWIRL-346). [flipOnDoubleTap] off: no double-tap flip (live, SWIRL-371).
 */
@Composable
internal fun CameraPreviewWithGestures(size: VideoSize, onPreviewSurface: (Surface?) -> Unit, state: CameraUiState, camera: CameraControl, evBottomInset: Dp = EV_ROW_EDGE, lockBadgeTopInset: Dp = LOCK_BADGE_EDGE, overlays: Boolean = true, zoomPill: Boolean = true, mixed: Boolean = false, flipOnDoubleTap: Boolean = true, evEndInset: ((previewWidth: Dp) -> Dp)? = null, evAtStart: Boolean = false, surface: Boolean = true, belowGestures: @Composable BoxScope.() -> Unit = {}) {
    val control by rememberUpdatedState(camera)
    // Taps and long presses on the preview: the focus ring and EV row show again (also on the same point).
    val focusTouches = remember { mutableIntStateOf(0) }
    DisposableEffect(camera) {
        VolumeKeyZoom.attach(camera)
        onDispose { VolumeKeyZoom.detach(camera) }
    }
    Box(contentAlignment = Alignment.Center) {
        // Without [surface] (dark screen, SWIRL-376) the picture stops drawing; overlays and the stream go on.
        if (surface) {
            key(size) { CameraPreview(size, onPreviewSurface, state.previewUpsideDown, mixed) }
        } else {
            // The same room, so the overlays above keep their size.
            Box(Modifier.aspectRatio(size.width.toFloat() / size.height))
        }
        // Between the picture and the gesture layer: what is drawn here (web overlays) never gets a touch.
        belowGestures()
        Box(
            modifier = Modifier.matchParentSize()
                .cameraTapGestures(flipOnDoubleTap, onFocusTouch = { focusTouches.intValue++ }) { control }
                .pointerInput(Unit) {
                    detectTransformGestures { _, _, zoom, _ -> if (zoom != 1f) control.zoomBy(zoom) }
                },
        )
        // overlays off: the touch lock hides the focus ring, AE/AF badge, EV row and zoom pill.
        if (overlays) CameraFocusOverlay(state, camera, evBottomInset, lockBadgeTopInset, evEndInset, focusTouches.intValue, evAtStart)
        if (overlays && zoomPill && state.zoomSupport.canZoom) ZoomPill(formatZoom(state.zoom), Modifier.align(Alignment.TopCenter).padding(8.dp))
    }
}

private val ZOOM_PILL_PADDING = 10.dp

/** The zoom factor ("1.0x") on a scrim pill, on one line (SWIRL-366); [zoomPillWidth] tells whether it fits. */
@Composable
internal fun ZoomPill(text: String, modifier: Modifier = Modifier) = Text(
    text,
    color = SwTheme.colors.onScrim,
    style = MaterialTheme.typography.labelLarge,
    maxLines = 1,
    softWrap = false,
    modifier = modifier.background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg)).padding(horizontal = ZOOM_PILL_PADDING, vertical = 4.dp),
)

/** How wide the [ZoomPill] for [text] is. */
@Composable
internal fun zoomPillWidth(text: String): Dp {
    val px = rememberTextMeasurer().measure(text, MaterialTheme.typography.labelLarge, softWrap = false, maxLines = 1).size.width
    return with(LocalDensity.current) { px.toDp() } + ZOOM_PILL_PADDING * 2
}

/**
 * Camera controls: flip, the lenses of the current side, the front preview mirror and the saved
 * start camera (SWIRL-107); the zoom options (SWIRL-108). Every action returns at once; a switch
 * or zoom while live keeps the stream.
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
internal fun CameraControls(state: CameraUiState, camera: CameraControl) {
    val current = state.current ?: return
    val selected = state.selectedLens ?: current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        OutlinedButton(enabled = state.canFlip, onClick = camera::flip) {
            Text(if (current.facing == Facing.FRONT) "Back camera" else "Front camera")
        }
        val lenses = state.currentFacingLenses
        if (lenses.size > 1) {
            lenses.forEach { lens ->
                FilterChip(selected = lens == selected, onClick = { camera.selectLens(lens.key) }, label = { Text(lens.label) })
            }
        }
    }
    if (current.facing == Facing.FRONT) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Switch(checked = state.mirrorFrontPreview, onCheckedChange = camera::setMirrorFrontPreview)
            Text("Mirror front preview (the stream is never mirrored)", style = MaterialTheme.typography.bodySmall)
        }
        state.mirrorSupport.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Start camera: ${state.startLens?.let(::lensName) ?: "back"}", style = MaterialTheme.typography.bodySmall)
        OutlinedButton(enabled = state.startLens != selected, onClick = camera::useCurrentAsStartCamera) {
            Text("Start with ${lensName(selected)}")
        }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        VolumeKeyAction.entries.forEach { a ->
            FilterChip(selected = a == state.volumeKeys, onClick = { camera.setVolumeKeys(a) }, label = { Text("Volume keys: ${a.label}") })
        }
    }
    SwitchRow("Keep zoom on flip", state.keepZoomOnSwitch, camera::setKeepZoomOnSwitch)
    SwitchRow(
        if (state.focusSupport.manualFocus) "Infinity focus" else "Infinity focus (fixed-focus lens)",
        state.infinityFocus,
        camera::setInfinityFocus,
        enabled = state.focusSupport.manualFocus,
    )
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Switch(checked = state.orientationLock, onCheckedChange = camera::setOrientationLock)
        Text("Lock orientation at stream start (off: follows the phone)", style = MaterialTheme.typography.bodySmall)
    }
    ImageControls(state, camera)
    FocusExposureControls(state, camera)
    StabilisationControls(state, camera)
    cameraStatusText(state)?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
}

/** "Back 3x", "Front 1x". */
internal fun lensName(lens: LensOption) = "${lens.facing.label} ${lens.label}"

/** Zoom, the last switch's note and its duration. */
internal fun cameraStatusText(state: CameraUiState): String? {
    val zoom = state.zoomSupport.takeIf { state.current != null }?.let { z ->
        when (z.method) {
            ZoomMethod.RATIO -> "Zoom ${formatZoom(state.zoom)} (zoom ratio ${z.range.lower}–${z.range.upper})"
            ZoomMethod.CROP -> "Zoom ${formatZoom(state.zoom)} (crop, up to ${z.range.upper}x)"
            ZoomMethod.NONE -> "No zoom on this camera"
        }
    }
    val parts = listOfNotNull(
        zoom,
        focusStatusText(state).takeIf { state.current != null },
        state.message,
        state.lastSwitchMs?.let { "last camera switch: first frame after $it ms" },
    )
    return parts.takeIf { it.isNotEmpty() }?.joinToString("\n")
}
