package com.streamwizard.irl.ui.screens.live

import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import com.streamwizard.irl.settings.LiveViewSettings
import kotlinx.coroutines.delay

/** No touch for this long while streaming: the live view goes clean (SWIRL-366); the setting's default (SWIRL-376). */
internal const val CLEAN_AFTER_MS = LiveViewSettings.HIDE_CONTROLS_DEFAULT_S * 1_000L

/** Label of the clean view's wake action (Switch Access, Voice Access). */
internal const val SHOW_CONTROLS = "Show controls"

private const val FADE_MS = 250

/** How many live sheets are open; [LiveSheet] counts itself in while open. */
internal class OpenLiveSheets {
    var count by mutableIntStateOf(0)
}

/** Provided by the live view; null elsewhere (nothing counts then). */
internal val LocalOpenLiveSheets = staticCompositionLocalOf<OpenLiveSheets?> { null }

/**
 * Clean mode is allowed only while [streaming], not [locked] (the lock has its own view), with no
 * sheet open, and never with TalkBack's touch exploration on: there a hidden control would be
 * unreachable.
 */
internal fun cleanModeAllowed(streaming: Boolean, locked: Boolean, sheetOpen: Boolean, touchExploration: Boolean) =
    streaming && !locked && !sheetOpen && !touchExploration

/**
 * [on]: the controls are hidden. [watch] goes on the live view's root: it sees every touch without
 * taking it. [chat] goes around the chat while [on]: a touch whose fingers all landed there scrolls
 * the chat and does not wake the controls. [wake] shows the controls.
 */
internal class CleanMode(val on: Boolean, val watch: Modifier, val chat: Modifier, val wake: () -> Unit)

/** The downs of the current touch, from its first finger: all of them, and those on the chat. */
private class Downs {
    var all = 0
    var chat = 0
}

/**
 * Clean after [afterMs] (0: never) from the last finger up while [cleanModeAllowed]; never during a
 * touch (a long drag or pinch). While clean, the controls come back when the last finger is up,
 * so a second finger landing a moment later still hits the tap catcher, not a control.
 * [start]: clean at once (previews).
 */
@Composable
internal fun rememberCleanMode(streaming: Boolean, locked: Boolean, sheetOpen: Boolean, afterMs: Long = CLEAN_AFTER_MS, start: Boolean = false): CleanMode {
    val allowed = afterMs > 0 && cleanModeAllowed(streaming, locked, sheetOpen, rememberTouchExploration())
    var clean by remember { mutableStateOf(start) }
    var pressed by remember { mutableStateOf(false) }
    var touches by remember { mutableIntStateOf(0) }
    val downs = remember { Downs() }
    LaunchedEffect(allowed, pressed, touches, afterMs) {
        if (!allowed) clean = false
        if (!allowed || clean || pressed) return@LaunchedEffect
        val seen = touches
        delay(afterMs)
        // A touch that came before this effect restarted (same frame) wins.
        if (!pressed && touches == seen) clean = true
    }
    val watch = remember {
        Modifier.pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) {
                    val changes = awaitPointerEvent(PointerEventPass.Initial).changes
                    // The root's Initial pass runs before the chat's: a new touch starts its count here.
                    if (changes.none { it.previousPressed }) {
                        downs.all = 0
                        downs.chat = 0
                    }
                    downs.all += changes.count { it.changedToDown() }
                    pressed = changes.any { it.pressed }
                    when {
                        // A quick tap may go down and up within one frame: the count restarts the wait.
                        !clean && changes.any { it.changedToDown() } -> touches++
                        // The last finger up; a touch only on the chat (a scroll) keeps the view clean.
                        clean && !pressed && changes.any { it.previousPressed } && downs.all > downs.chat -> {
                            clean = false
                            touches++
                        }
                    }
                }
            }
        }
    }
    val chat = remember {
        Modifier.pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) downs.chat += awaitPointerEvent(PointerEventPass.Initial).changes.count { it.changedToDown() }
            }
        }
    }
    return CleanMode(clean && allowed, watch, chat, wake = {
        clean = false
        touches++
    })
}

/**
 * For what clean mode hides: a short fade, and while hidden out of TalkBack's and the keyboard's
 * reach (the tap catcher keeps touches off it).
 */
@Composable
internal fun cleanFade(clean: Boolean): Modifier {
    val alpha by animateFloatAsState(if (clean) 0f else 1f, tween(FADE_MS), label = "clean mode")
    val faded = Modifier.graphicsLayer { this.alpha = alpha }
    return if (clean) faded.clearAndSetSemantics {}.then(NoFocus) else faded
}

/**
 * For the plates clean mode keeps in sight (battery, mic meter, links; SWIRL-376): no fade, but out
 * of the keyboard's reach. The tap catcher takes their touches; the links plate drops its click itself.
 */
internal fun cleanKeep(clean: Boolean): Modifier = if (clean) NoFocus else Modifier

// A group that focus may not enter: canFocus alone covers only the group's own node, not its buttons.
private val NoFocus = Modifier.focusProperties { onEnter = { cancelFocusChange() } }.focusGroup()

/**
 * In clean mode, over the whole live view: takes every touch until the last finger is up (the
 * watch then wakes the controls), so it never focuses the camera, flips it or presses a hidden
 * button. Its click action wakes them for Switch Access and Voice Access. Draw it after
 * everything but the lock; only what clean mode keeps and lifts above it (the chat) is touched.
 */
@Composable
internal fun BoxScope.CleanTapCatcher(clean: Boolean, wake: () -> Unit) {
    if (!clean) return
    Box(
        Modifier.matchParentSize()
            .semantics { onClick(label = SHOW_CONTROLS) { wake(); true } }
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) awaitPointerEvent().changes.forEach { it.consume() }
                }
            },
    )
}

/** TalkBack's touch exploration, followed while shown. */
@Composable
private fun rememberTouchExploration(): Boolean {
    val manager = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var on by remember(manager) { mutableStateOf(manager?.isTouchExplorationEnabled == true) }
    DisposableEffect(manager) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { on = it }
        manager?.addTouchExplorationStateChangeListener(listener)
        onDispose { manager?.removeTouchExplorationStateChangeListener(listener) }
    }
    return on
}
