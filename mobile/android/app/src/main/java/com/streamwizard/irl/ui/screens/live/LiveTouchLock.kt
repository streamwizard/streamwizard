package com.streamwizard.irl.ui.screens.live

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.VolumeKeyZoom
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How long the unlock control must be held to unlock. */
internal const val UNLOCK_HOLD_MS = 1_200

internal const val LOCK_PLATE_DESCRIPTION = "Touch lock on. Hold to unlock"

/** The dim over the live view while locked, light enough to still check the framing (SWIRL-371); the plates that stay readable draw above it. */
internal val LockDim = Color.Black.copy(alpha = 0.25f)

/**
 * Touch lock (SWIRL-121): while [locked] a layer over the whole live view takes every touch, the
 * back gesture included, until the unlock control at the bottom centre is held for
 * [UNLOCK_HOLD_MS]. Draw it after everything but the dark screen. The caller keeps the state (locks at
 * each Go live with the setting, or by the rail's Lock screen button, SWIRL-376).
 *
 * The layer outlives the unlock until every finger of a press that began on it is up: without
 * it, a new contact during that press (a held thumb the touchscreen reports as a second pointer,
 * a palm) was hit-tested anew and landed on the preview's long press, AE/AF lock at the hold point.
 */
@Composable
internal fun BoxScope.LiveTouchLock(locked: Boolean, onUnlock: () -> Unit, dark: Boolean = false) {
    var pressed by remember { mutableStateOf(false) }
    if (!locked && !pressed) return
    Box(
        Modifier.matchParentSize()
            // Being hit is enough to keep touches from everything below. No consume(): it is not
            // needed, and a consumed jitter must not end the unlock hold.
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) pressed = awaitPointerEvent(PointerEventPass.Final).changes.any { it.pressed }
                }
            },
    ) {
        // 28 dp up: the hint clears the gesture-navigation zone at the bottom edge.
        if (locked) UnlockControl(onUnlock, Modifier.align(Alignment.BottomCenter).padding(bottom = 28.dp).then(switcherMark(SwitcherMark.UNLOCK)))
    }
    if (locked) {
        // Not while [dark]: there Back wakes the dark screen, back to this lock.
        BackHandler(enabled = !dark) {}
        PauseVolumeKeyZoom()
    }
}

/** Volume keys do not zoom while composed (touch lock, dark screen). */
@Composable
internal fun PauseVolumeKeyZoom() {
    DisposableEffect(Unit) {
        val owner = Any()
        VolumeKeyZoom.pause(owner)
        onDispose { VolumeKeyZoom.resume(owner) }
    }
}

/** Keeps a press-and-hold as long as it says, whatever the phone's animation speed. */
internal object RealTime : MotionDurationScale {
    override val scaleFactor = 1f
}

/** Round lock button whose ring fills during the hold, "Hold to unlock" under it. */
@Composable
private fun UnlockControl(onUnlock: () -> Unit, modifier: Modifier) {
    val progress = remember { Animatable(0f) }
    val haptics = LocalHapticFeedback.current
    val unlock by rememberUpdatedState(onUnlock)
    val onScrim = SwTheme.colors.onScrim
    Column(
        modifier
            .semantics(mergeDescendants = true) {
                contentDescription = LOCK_PLATE_DESCRIPTION
                customActions = listOf(CustomAccessibilityAction("Unlock") { unlock(); true })
            }
            .pointerInput(Unit) {
                coroutineScope {
                    awaitEachGesture {
                        awaitFirstDown(requireUnconsumed = false)
                        // Ring at real speed even with animations off; the unlock waits on a plain delay,
                        // which the animator duration scale does not shorten.
                        val ring = launch(RealTime) { progress.animateTo(1f, tween(UNLOCK_HOLD_MS, easing = LinearEasing)) }
                        val hold = launch {
                            delay(UNLOCK_HOLD_MS.toLong())
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            unlock()
                        }
                        // Own loop instead of detectTapGestures: jitter or a slide must not end the hold.
                        do {
                            val event = awaitPointerEvent()
                        } while (event.changes.any { it.pressed })
                        hold.cancel()
                        ring.cancel()
                        launch { progress.snapTo(0f) }
                    }
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(Modifier.size(80.dp).background(SwTheme.colors.scrim, CircleShape), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(
                progress = { progress.value },
                // The control's description says it all; no extra "0 percent" stop for TalkBack.
                modifier = Modifier.size(80.dp).clearAndSetSemantics {},
                color = onScrim,
                strokeWidth = 4.dp,
                trackColor = onScrim.copy(alpha = 0.25f),
            )
            Icon(Icons.Filled.Lock, contentDescription = null, tint = onScrim, modifier = Modifier.size(32.dp))
        }
        Text(
            "Hold to unlock",
            color = onScrim,
            style = liveText(13, 600),
            modifier = Modifier.background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg)).padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}
