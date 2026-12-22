package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalAccessibilityManager
import kotlinx.coroutines.delay
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.FocusMode
import com.streamwizard.irl.media.camera.formatEv
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/**
 * The preview's taps (SWIRL-109): tap focuses and meters there, long press locks focus and
 * exposure there, double-tap flips (SWIRL-107) when [flipOnDoubleTap]: then a single tap waits out
 * the double-tap timeout. Off while live (SWIRL-371): a fumble must not switch to the selfie camera.
 */
internal fun Modifier.cameraTapGestures(flipOnDoubleTap: Boolean = true, onFocusTouch: () -> Unit = {}, camera: () -> CameraControl): Modifier {
    // A second finger (a pinch) makes the gesture no tap or long press; both pointerInputs keep this first one.
    val multiTouch = AtomicBoolean(false)
    return pointerInput(Unit) {
        awaitEachGesture {
            multiTouch.set(false)
            do {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                if (event.changes.count { it.pressed } > 1) multiTouch.set(true)
            } while (event.changes.any { it.pressed })
        }
    }.pointerInput(flipOnDoubleTap) {
        detectTapGestures(
            onDoubleTap = if (flipOnDoubleTap) ({ camera().flip() }) else null,
            onTap = {
                if (!multiTouch.get()) {
                    camera().focusAt(it.x / size.width, it.y / size.height)
                    onFocusTouch()
                }
            },
            onLongPress = {
                if (!multiTouch.get()) {
                    camera().lockAt(it.x / size.width, it.y / size.height)
                    onFocusTouch()
                }
            },
        )
    }
}

private val RING = 64.dp

/** The EV row's slider: narrower when it sits by the rail, so the row clears the large chat (SWIRL-371). */
private val EV_SLIDER_WIDTH = 200.dp
private val EV_SLIDER_WIDTH_BY_RAIL = 150.dp

/**
 * The EV row's end gap inside the preview for a gap of [fromScreenEnd] to the screen's end: the
 * preview (fit, centred) leaves a side gap of half the width it does not fill (SWIRL-371).
 */
internal fun evRowEndInset(screenWidth: Dp, previewWidth: Dp, fromScreenEnd: Dp): Dp =
    maxOf(EV_ROW_EDGE, fromScreenEnd - maxOf(0.dp, (screenWidth - previewWidth) / 2))

/** How long the focus ring and EV row stay without a touch (SWIRL-371). */
internal const val FOCUS_UI_MS = 4_000L

/** The EV row's default gap to the screen edge. */
internal val EV_ROW_EDGE = 8.dp

/** The lock badge's default gap to the top and start edges. */
internal val LOCK_BADGE_EDGE = 8.dp

/**
 * On the preview (SWIRL-109): a ring at the tapped point, an "AE/AF LOCK" badge while locked,
 * and while off auto (a point or EV not 0) a compact EV slider with an "Auto" button.
 * [evBottomInset] is the gap from the bottom edge to that row (the live view lifts it above the mic meter).
 * [lockBadgeTopInset] is the gap from the top edge to the badge (the live view puts it under the status plate, SWIRL-308).
 * [evEndInset] (from the preview's width): the row sits at the bottom end this far from the
 * preview's end edge with a narrower slider, not centred (the live view keeps it by the rail, clear of the chat, SWIRL-371);
 * [evAtStart]: at the bottom start, that far from the start edge instead (the chat on the right, SWIRL-437).
 * The ring and the row go after [FOCUS_UI_MS] without a new tap or slider touch (SWIRL-371); the
 * point and EV stay, and so does the badge while locked. Each new [touches] (a tap or long press,
 * also on the same point) shows them again.
 */
@Composable
internal fun BoxScope.CameraFocusOverlay(
    state: CameraUiState,
    camera: CameraControl,
    evBottomInset: Dp = EV_ROW_EDGE,
    lockBadgeTopInset: Dp = LOCK_BADGE_EDGE,
    evEndInset: ((previewWidth: Dp) -> Dp)? = null,
    touches: Int = 0,
    evAtStart: Boolean = false,
) {
    val fe = state.focus
    val slider = remember { MutableInteractionSource() }
    val touching = slider.collectIsPressedAsState().value || slider.collectIsDraggedAsState().value
    var shown by remember { mutableStateOf(true) }
    // TalkBack and other services get longer (or no) timeout for controls.
    val timeoutMs = LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(FOCUS_UI_MS, containsControls = true) ?: FOCUS_UI_MS
    // A new tap, long press or EV step: shown again for another full timeout.
    LaunchedEffect(fe, touches, touching, timeoutMs) {
        shown = true
        if (!touching && timeoutMs != Long.MAX_VALUE) {
            delay(timeoutMs)
            shown = false
        }
    }
    val locked = fe.mode == FocusMode.LOCKED
    // SWIRL-436: focus stays at infinity, a tap or long press only meters (and locks) exposure.
    val infinity = state.focusAtInfinity
    if (fe.mode != FocusMode.AUTO && shown) {
        val ring = when {
            infinity && locked -> "Exposure locked here"
            infinity -> "Exposure point"
            locked -> "Focus and exposure locked here"
            else -> "Focus point"
        }
        BoxWithConstraints(Modifier.matchParentSize()) {
            Box(
                Modifier.offset(x = maxWidth * fe.x - RING / 2, y = maxHeight * fe.y - RING / 2).size(RING)
                    .border(2.dp, if (locked) SwTheme.colors.statusWarn else SwTheme.colors.onScrim, CircleShape)
                    .semantics { contentDescription = ring },
            )
        }
    }
    if (locked || infinity) {
        Row(
            Modifier.align(Alignment.TopStart).padding(start = LOCK_BADGE_EDGE, top = lockBadgeTopInset),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (infinity) FocusBadge("∞ FOCUS", SwTheme.colors.onScrim, "Focus at infinity")
            if (locked) {
                if (infinity) FocusBadge("AE LOCK", SwTheme.colors.statusWarn, "Exposure locked")
                else FocusBadge("AE/AF LOCK", SwTheme.colors.statusWarn, "Focus and exposure locked")
            }
        }
    }
    if (fe.isDefault || !shown) return
    BoxWithConstraints(Modifier.matchParentSize()) {
        val end = evEndInset?.invoke(maxWidth)
        Row(
            modifier = Modifier.align(if (end == null) Alignment.BottomCenter else if (evAtStart) Alignment.BottomStart else Alignment.BottomEnd)
                .padding(start = if (evAtStart) end ?: EV_ROW_EDGE else EV_ROW_EDGE, top = EV_ROW_EDGE, end = if (evAtStart) EV_ROW_EDGE else end ?: EV_ROW_EDGE, bottom = evBottomInset)
                .background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg))
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (state.focusSupport.canEv) {
                Text(formatEv(fe.evIndex, state.focusSupport.evStep), color = SwTheme.colors.onScrim, style = MaterialTheme.typography.labelLarge)
                EvSlider(state, camera, Modifier.width(if (end == null) EV_SLIDER_WIDTH else EV_SLIDER_WIDTH_BY_RAIL), slider)
            }
            TextButton(
                onClick = camera::resetFocusExposure,
                modifier = Modifier.semantics { contentDescription = "Back to auto focus and exposure" },
            ) { Text("Auto", color = SwTheme.colors.onScrim) }
        }
    }
}

/** A text badge on the preview's top left (the lock, infinity focus); the text says it, not only the colour. */
@Composable
private fun FocusBadge(text: String, color: Color, description: String) {
    Text(
        text,
        color = color,
        style = MaterialTheme.typography.labelLarge,
        modifier = Modifier.background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg))
            .padding(horizontal = 10.dp, vertical = 4.dp)
            .semantics { contentDescription = description },
    )
}

/** EV compensation in the camera's steps; nothing on a camera without compensation. */
@Composable
private fun EvSlider(state: CameraUiState, camera: CameraControl, modifier: Modifier = Modifier, interactionSource: MutableInteractionSource? = null) {
    val range = state.focusSupport.evRange
    Slider(
        interactionSource = interactionSource ?: remember { MutableInteractionSource() },
        value = state.focus.evIndex.toFloat(),
        onValueChange = { camera.setExposureIndex(it.roundToInt()) },
        valueRange = range.first.toFloat()..range.last.toFloat(),
        steps = (range.last - range.first - 1).coerceAtLeast(0),
        colors = SliderDefaults.colors(thumbColor = SwTheme.colors.onScrim, activeTrackColor = SwTheme.colors.onScrim),
        modifier = modifier.semantics { contentDescription = "Exposure compensation" },
    )
}

/** Test screens (SWIRL-109): the EV slider and the "Auto" button, always shown. */
@Composable
internal fun FocusExposureControls(state: CameraUiState, camera: CameraControl) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Exposure ${formatEv(state.focus.evIndex, state.focusSupport.evStep)}", style = MaterialTheme.typography.bodySmall)
        if (state.focusSupport.canEv) EvSlider(state, camera, Modifier.width(240.dp))
        OutlinedButton(enabled = !state.focus.isDefault, onClick = camera::resetFocusExposure) { Text("Auto focus/exposure") }
    }
}

/** "Focus/exposure: tap point, +0.7 EV" for [cameraStatusText]. */
internal fun focusStatusText(state: CameraUiState): String {
    val mode = when (state.focus.mode) {
        FocusMode.AUTO -> "auto"
        FocusMode.POINT -> "tap point"
        FocusMode.LOCKED -> "locked"
    }
    val s = state.focusSupport
    val caps = "AF regions ${s.maxAfRegions}, AE regions ${s.maxAeRegions}, EV ${s.evRange.first}..${s.evRange.last}"
    val infinity = if (state.focusAtInfinity) ", focus at infinity" else ""
    return "Focus/exposure: $mode$infinity, ${formatEv(state.focus.evIndex, s.evStep)} ($caps, manual focus ${s.manualFocus})"
}
