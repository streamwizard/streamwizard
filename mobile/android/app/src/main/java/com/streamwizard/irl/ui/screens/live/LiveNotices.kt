package com.streamwizard.irl.ui.screens.live

import android.os.SystemClock
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.layout.onSizeChanged
import kotlin.math.sign
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import kotlin.math.abs
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import kotlinx.coroutines.delay

/** How long a timed notice stays (SWIRL-377). */
const val TIMED_NOTICE_MS = 4_000L

val BACK_ONLINE_NOTICE = TroubleBanner("Back online", "Viewers see you again.", tone = NoticeTone.INFO, timed = true)

/**
 * The timed notices (SWIRL-377): "Back online" when a drop or a session recovery ends, "<kind>
 * connection back" when a lost link answers again. Each one shows for [dwellMs]; a newer one
 * replaces it. The stay-until-fixed ones come from [troubleBanner].
 */
class TimedNotices(private val dwellMs: Long = TIMED_NOTICE_MS) {
    private var wasOffline = false
    private var downIds = emptySet<Int>()
    private var notice: TroubleBanner? = null
    private var sinceMs = 0L

    /** When the current notice goes; Long.MAX_VALUE without one. */
    val expiresAtMs: Long get() = if (notice == null) Long.MAX_VALUE else sinceMs + dwellMs

    /** Feed every new state with the time; returns the timed notice to show now, null for none. */
    fun update(state: StreamState, nowMs: Long): TroubleBanner? {
        if (state.phase != StreamPhase.STREAMING) {
            wasOffline = false
            downIds = emptySet()
            notice = null
            return null
        }
        // As troubleBanner: a link that never answered is still coming up, not lost.
        val down = state.links.filter { !it.alive && it.lastRxAgeUs != Long.MAX_VALUE }.map { it.linkId }.toSet()
        val up = state.links.filter { it.alive }
        val offline = state.recovery != RecoveryState.NONE || (down.isNotEmpty() && up.isEmpty())
        // By link id: another link of the same kind being up is not "back".
        val returned = up.firstOrNull { it.linkId in downIds && it.linkId !in down }
        val back = when {
            offline -> null
            wasOffline -> BACK_ONLINE_NOTICE
            returned != null -> TroubleBanner(
                "${returned.kind.displayName()} connection back",
                "Streaming on ${up.map { it.kind.displayName() }.distinct().joinToString(" and ")}.",
                tone = NoticeTone.INFO,
                timed = true,
            )
            else -> null
        }
        if (back != null) {
            notice = back
            sinceMs = nowMs
        } else if (offline || !downIds.containsAll(down)) {
            // A new loss ends the good news: never "Back online" next to "All connections lost".
            notice = null
        }
        wasOffline = offline
        downIds = down
        if (notice != null && nowMs - sinceMs >= dwellMs) notice = null
        return notice
    }
}

/** [TimedNotices] for the live screen: redraws once a notice is due to go. */
@Composable
internal fun rememberTimedNotice(stream: StreamState): TroubleBanner? {
    val notices = remember { TimedNotices() }
    var tick by remember { mutableIntStateOf(0) }
    tick // Read, so the timer below redraws this.
    val notice = notices.update(stream, SystemClock.elapsedRealtime())
    val expiresAt = notices.expiresAtMs
    // A little past the expiry: a timer that ends a hair early would leave the notice up.
    LaunchedEffect(expiresAt) {
        if (expiresAt != Long.MAX_VALUE) {
            delay(expiresAt - SystemClock.elapsedRealtime() + 50)
            tick++
        }
    }
    return notice
}

/** Quiet time after a buzz: a flapping link or a drop that escalates through banners buzzes once. */
const val NOTICE_HAPTIC_GAP_MS = 30_000L

/** Buzz for a stay-until-fixed notice: a new title, and no buzz in the last [gapMs] (SWIRL-377). */
class NoticeBuzz(private val gapMs: Long = NOTICE_HAPTIC_GAP_MS) {
    private var lastTitle: String? = null
    private var lastBuzzMs = Long.MIN_VALUE

    fun shouldBuzz(title: String?, nowMs: Long): Boolean {
        val buzz = title != null && title != lastTitle && (lastBuzzMs == Long.MIN_VALUE || nowMs - lastBuzzMs >= gapMs)
        if (title != null) lastTitle = title
        if (buzz) lastBuzzMs = nowMs
        return buzz
    }
}

/** One short buzz when a new stay-until-fixed notice shows (SWIRL-377): a glance can miss it. */
@Composable
internal fun NoticeHaptic(banner: TroubleBanner?) {
    val haptics = LocalHapticFeedback.current
    val buzz = remember { NoticeBuzz() }
    LaunchedEffect(banner?.title) {
        if (buzz.shouldBuzz(banner?.title, SystemClock.elapsedRealtime())) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
    }
}

/**
 * The stay-until-fixed notice, then the timed one under it, which fades in and out (SWIRL-377).
 * A sideways swipe hides one (it may cover the chat); it shows again once its title changes or it comes back.
 */
@Composable
internal fun LiveNoticeStack(
    state: TroubleBanner?,
    timed: TroubleBanner?,
    modifier: Modifier = Modifier,
    onAction: ((BannerAction) -> Unit)? = null,
    /** False on the dark screen: a tap on a notice falls through and wakes it. */
    swipeable: Boolean = true,
) {
    // Keeps the words up while the notice fades out.
    var last by remember { mutableStateOf(timed) }
    if (timed != null) last = timed
    var stateGone by remember(state?.title) { mutableStateOf(false) }
    var timedGone by remember(timed?.title) { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        state?.takeIf { !stateGone }?.let { SwipeAway(swipeable, { stateGone = true }) { TroubleBannerView(it, onAction = onAction) } }
        AnimatedVisibility(timed != null && !timedGone, enter = fadeIn(), exit = fadeOut()) {
            // Keyed: a new notice during the fade-out starts unswiped.
            last?.let { key(it.title) { SwipeAway(swipeable, { timedGone = true }) { TroubleBannerView(it) } } }
        }
    }
}

/** A flick this fast takes a notice away however short the drag. */
private val SWIPE_FLING = 800.dp

/**
 * Follows a sideways drag and fades with it: gone at one notice width. Let go past a third of the
 * width, or flicked, it slides out the rest and [onGone] runs; short of that it springs back.
 * TalkBack gets a Dismiss action.
 */
@Composable
private fun SwipeAway(enabled: Boolean, onGone: () -> Unit, content: @Composable () -> Unit) {
    if (!enabled) return content()
    var dx by remember { mutableFloatStateOf(0f) }
    var width by remember { mutableIntStateOf(0) }
    val gone by rememberUpdatedState(onGone)
    val flingPx = with(LocalDensity.current) { SWIPE_FLING.toPx() }
    val drag = rememberDraggableState { dx += it }
    // Inside the drag mutex: a new grab cancels the spring-back or slide-out and the finger takes over.
    suspend fun glide(to: Float, spec: AnimationSpec<Float>) = drag.drag { animate(dx, to, animationSpec = spec) { x, _ -> dragBy(x - dx) } }
    Box(
        Modifier
            .onSizeChanged { width = it.width }
            .graphicsLayer { translationX = dx; alpha = if (width == 0) 1f else (1f - abs(dx) / width).coerceIn(0f, 1f) }
            .draggable(
                drag,
                Orientation.Horizontal,
                onDragStopped = { velocity ->
                    val flung = abs(velocity) >= flingPx
                    if (flung || abs(dx) >= width / 3f) {
                        // Decided: gone even when a grab cuts the slide short.
                        try { glide(width * (if (flung) sign(velocity) else sign(dx)), tween(SWIPE_OUT_MS)) } finally { gone() }
                    } else {
                        glide(0f, spring())
                    }
                },
            )
            // Merged: TalkBack focuses the notice as one, with the action on it.
            .semantics(mergeDescendants = true) { customActions = listOf(CustomAccessibilityAction("Dismiss") { gone(); true }) },
    ) { content() }
}

private const val SWIPE_OUT_MS = 150

/**
 * Where the notices start (SWIRL-377): below the top plates they share columns with, never over them (SWIRL-317).
 * The status plate keeps room for its hidden info lines, so a notice right of it starts under the phone plate:
 * higher on a short phone. Coordinates are the top row's, which starts at the screen's top start.
 */
internal class NoticeRoom {
    private var statusEnd by mutableIntStateOf(0)
    // Both include the status column's LIVE_EDGE padding; below the plate it is the notices' gap.
    private var statusBottom by mutableIntStateOf(0)
    private var middleBottom by mutableIntStateOf(0)
    private var phoneBottom by mutableIntStateOf(0)

    /** On the status column, before its edge padding. */
    val status = Modifier.onPlaced { it.boundsInParent().let { b -> statusEnd = b.right.toInt(); statusBottom = b.bottom.toInt() } }
    /** On the viewers/zoom slot between the corner plates. */
    val middle = Modifier.onPlaced { middleBottom = it.boundsInParent().bottom.toInt() }
    /** On the phone plate, before its padding. */
    val phone = Modifier.onPlaced { phoneBottom = it.boundsInParent().bottom.toInt() }

    /** Centres the notices across the row, clear of the rail ([NOTICE_SIDE] each side), and drops them to the room's top. */
    val place = Modifier.layout { measurable, constraints ->
        val side = NOTICE_SIDE.roundToPx()
        val gap = NOTICE_GAP.roundToPx()
        val width = constraints.maxWidth
        val p = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0, maxWidth = (width - 2 * side).coerceAtLeast(0)))
        val left = side + (width - 2 * side - p.width) / 2
        val right = maxOf(middleBottom, phoneBottom) + gap
        // statusEnd includes the column's edge padding: the plate itself ends LIVE_EDGE before it.
        val top = if (left >= statusEnd - LIVE_EDGE.roundToPx() + gap) right else maxOf(statusBottom, right)
        layout(width, top + p.height) { p.place(left, top) }
    }
}

/** The notices' side room: clear of the rail on the right, mirrored on the left. */
private val NOTICE_SIDE = 96.dp

/** Between the top plates and the notices. */
private val NOTICE_GAP = 8.dp
