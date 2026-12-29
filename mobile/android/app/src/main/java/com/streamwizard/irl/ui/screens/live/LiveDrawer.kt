package com.streamwizard.irl.ui.screens.live

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.OnLive
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme
import com.streamwizard.irl.workflows.PressState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

// The drawer beside the rail: a swipe left on the rail or its arrow opens it. It holds what the rail
// has no room for, each with its name. The rail stays in reach while it is open.

private val DRAWER_WIDTH = 400.dp
private val DRAWER_END = RAIL_WIDTH + LIVE_EDGE + 8.dp
private const val DRAWER_COLUMNS = 4
private const val SLIDE_MS = 200

/** Lighter than a sheet's scrim: the streamer keeps filming with the drawer open. */
private const val DRAWER_DIM = 0.35f

/** A swipe this fast (dp/s) opens or closes the drawer, however short. */
private const val FLING_DP = 400f

/** Whether the drawer is [open], and how far it is out ([progress], 0 to 1) while a finger or the slide moves it. */
@Stable
internal class LiveDrawerState(open: Boolean = false) {
    var open by mutableStateOf(open)
        private set
    val progress = Animatable(if (open) 1f else 0f)

    /** Any part of it is in sight. */
    val visible by derivedStateOf { progress.value > 0f || this.open }

    /** How far a finger drags it from shut to open. */
    internal var travelPx by mutableIntStateOf(0)

    /** [open] changes at once, so it is saved right also when a button leaves the live view. */
    fun slide(scope: CoroutineScope, toOpen: Boolean) {
        open = toOpen
        scope.launch { progress.animateTo(if (toOpen) 1f else 0f, tween(SLIDE_MS)) }
    }

    suspend fun dragBy(px: Float) {
        if (travelPx > 0) progress.snapTo((progress.value - px / travelPx).coerceIn(0f, 1f))
    }

    companion object {
        val Saver = Saver<LiveDrawerState, Boolean>(save = { it.open }, restore = { LiveDrawerState(it) })
    }
}

@Composable
internal fun rememberLiveDrawer(): LiveDrawerState {
    val drawer = rememberSaveable(saver = LiveDrawerState.Saver) { LiveDrawerState() }
    // Known before the drawer is first drawn, so the very first swipe follows the finger too.
    drawer.travelPx = with(LocalDensity.current) { DRAWER_WIDTH.roundToPx() }
    return drawer
}

/** A sideways swipe here moves the drawer with the finger. */
@Composable
internal fun Modifier.dragsDrawer(drawer: LiveDrawerState): Modifier {
    val scope = rememberCoroutineScope()
    val fling = with(LocalDensity.current) { FLING_DP.dp.toPx() }
    return draggable(
        state = rememberDraggableState { px -> scope.launch { drawer.dragBy(px) } },
        orientation = Orientation.Horizontal,
        onDragStopped = { velocity ->
            val toOpen = when {
                velocity < -fling -> true
                velocity > fling -> false
                else -> drawer.progress.value > 0.5f
            }
            drawer.slide(scope, toOpen)
        },
    )
}

/** The panel, left of the rail, over a light scrim. A tap beside it, the X, a swipe right or back closes it. */
@Composable
internal fun BoxScope.LiveDrawer(drawer: LiveDrawerState, content: @Composable ColumnScope.() -> Unit) {
    val scope = rememberCoroutineScope()
    if (!drawer.visible) return
    val close: () -> Unit = { drawer.slide(scope, false) }
    if (drawer.open) BackHandler(onBack = close)
    // Counted like a sheet: no clean mode while it is open.
    LocalOpenLiveSheets.current?.let { sheets ->
        DisposableEffect(sheets) {
            sheets.count++
            onDispose { sheets.count-- }
        }
    }
    val shape = RoundedCornerShape(Radius.xl)
    var panelPx by remember { mutableIntStateOf(0) }
    Box(
        Modifier.matchParentSize()
            .graphicsLayer { alpha = drawer.progress.value }
            .background(Color.Black.copy(alpha = DRAWER_DIM))
            .pointerInput(Unit) { detectTapGestures { close() } },
    )
    Box(Modifier.matchParentSize().padding(start = LIVE_EDGE, top = LIVE_EDGE, bottom = LIVE_EDGE, end = DRAWER_END)) {
        Column(
            Modifier.align(Alignment.CenterEnd).widthIn(max = DRAWER_WIDTH).fillMaxWidth()
                .onSizeChanged { panelPx = it.width }
                // Out from under the rail: shut, it is all the way past the screen's edge.
                .graphicsLayer {
                    translationX = (1f - drawer.progress.value) * (panelPx + DRAWER_END.toPx())
                    alpha = if (panelPx == 0) 0f else 1f
                }
                .background(MaterialTheme.colorScheme.surfaceContainerHigh, shape)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
                // Taps inside stay in it.
                .pointerInput(Unit) { detectTapGestures { } }
                .dragsDrawer(drawer)
                .semantics { paneTitle = DRAWER_TITLE }
                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(DRAWER_TITLE, color = SwTheme.colors.onScrim, style = liveText(17, 700), modifier = Modifier.weight(1f).semantics { heading() })
                IconButton(onClick = close, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Filled.Close, "Close", tint = SwTheme.colors.onScrim)
                }
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), content = content)
        }
    }
}

internal const val DRAWER_TITLE = "More buttons"

/**
 * One drawer button: [label] on it (a line break where a long word may split), [description] for TalkBack. [checked] null: a plain button, else
 * a toggle. [reason] greys it out and a tap says why. [color]: a workflow button's own; [press]: where its last tap is.
 */
internal data class DrawerButton(
    val label: String,
    val icon: ImageVector,
    val description: String,
    val checked: Boolean? = null,
    val reason: String? = null,
    val color: Color? = null,
    val press: PressState? = null,
    val onClick: () -> Unit,
)

@Composable
internal fun DrawerButtons(buttons: List<DrawerButton>, onSayWhy: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        buttons.chunked(DRAWER_COLUMNS).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { b -> SayWhyBox(b.reason, b.label.replace("\n", ""), Modifier.weight(1f), say = onSayWhy) { DrawerTile(b) } }
                repeat(DRAWER_COLUMNS - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun DrawerTile(b: DrawerButton) {
    val on = b.checked == true
    val ink = if (on) OnLive else if (b.color != null) Color.White else SwTheme.colors.onScrim
    val enabled = b.reason == null
    Column(
        Modifier.fillMaxWidth().heightIn(min = 84.dp)
            .alpha(if (enabled) 1f else 0.38f)
            .clip(RoundedCornerShape(Radius.lg))
            .background(if (on) SwTheme.colors.onScrim else b.color ?: SwTheme.colors.onScrim.copy(alpha = 0.08f))
            .then(
                if (b.checked != null) Modifier.toggleable(b.checked, enabled, Role.Switch) { b.onClick() }
                else Modifier.clickable(enabled, role = Role.Button, onClick = b.onClick),
            )
            .semantics {
                contentDescription = b.description
                b.press?.let {
                    stateDescription = if (it == PressState.SENT) "Sent" else "Sending"
                    liveRegion = LiveRegionMode.Polite
                }
            }
            .padding(horizontal = 4.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        when (b.press) {
            PressState.SENDING -> CircularProgressIndicator(Modifier.size(24.dp), color = ink, strokeWidth = 2.dp)
            PressState.SENT -> Icon(Icons.Filled.Check, null, tint = ink, modifier = Modifier.size(24.dp))
            null -> Icon(b.icon, null, tint = ink, modifier = Modifier.size(24.dp))
        }
        // The description says it already.
        Text(
            b.label, color = ink, style = liveText(13, 600), textAlign = TextAlign.Center,
            // A workflow's name can be long.
            maxLines = if (b.color != null) 2 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clearAndSetSemantics {},
        )
    }
}

/** The phone's own tools, in the drawer's order; a null callback leaves its button out. */
@Composable
internal fun phoneTools(
    onSettings: () -> Unit,
    onLock: () -> Unit,
    /** Null on a camera without a flash. */
    onToggleTorch: (() -> Unit)?,
    torchOn: Boolean,
    onSnapshot: (() -> Unit)?,
    pip: PipButton?,
    cover: StreamCover,
    onCover: ((StreamCover) -> Unit)?,
    /** Only while streaming. */
    onDark: (() -> Unit)?,
    /** Only before live. */
    onEditLayout: (() -> Unit)?,
): List<DrawerButton> = listOfNotNull(
    onToggleTorch?.let {
        DrawerButton(
            "Flashlight", ImageVector.vectorResource(if (torchOn) R.drawable.ic_live_torch_on else R.drawable.ic_live_torch_off),
            if (torchOn) "Flashlight on, tap to turn off" else "Turn flashlight on", checked = torchOn, onClick = it,
        )
    },
    onSnapshot?.let { DrawerButton("Snapshot", ImageVector.vectorResource(R.drawable.ic_live_snapshot), "Save a snapshot to the gallery", onClick = it) },
    pip?.let {
        DrawerButton(
            "Picture-in-\npicture", ImageVector.vectorResource(R.drawable.ic_live_pip),
            if (it.on) "Picture-in-picture on, tap to turn off" else "Turn picture-in-picture on", checked = it.on, reason = it.reason, onClick = it.onClick,
        )
    },
    onCover?.let {
        val on = cover == StreamCover.StartingSoon
        DrawerButton(
            coverTitle(StreamCover.StartingSoon), ImageVector.vectorResource(R.drawable.ic_live_starting_soon),
            coverDescription(StreamCover.StartingSoon, on), checked = on, onClick = { it(StreamCover.StartingSoon) },
        )
    },
    DrawerButton("Lock screen", Icons.Filled.Lock, "Lock screen", onClick = onLock),
    onDark?.let { DrawerButton("Dark screen", ImageVector.vectorResource(R.drawable.ic_live_dark), "Dark screen", onClick = it) },
    onEditLayout?.let { DrawerButton("Edit layout", ImageVector.vectorResource(R.drawable.ic_live_layout), "Edit overlay layout", onClick = it) },
    DrawerButton("Settings", ImageVector.vectorResource(R.drawable.ic_live_tune), "Settings", onClick = onSettings),
)
