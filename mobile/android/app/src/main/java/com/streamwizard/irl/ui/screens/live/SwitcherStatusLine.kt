package com.streamwizard.irl.ui.screens.live

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.streamwizard.irl.R
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.switcher.SWITCHER_STATUS_STALE_MS
import com.streamwizard.irl.switcher.SwitcherAction
import com.streamwizard.irl.switcher.SwitcherLine
import com.streamwizard.irl.switcher.SwitcherLineInput
import com.streamwizard.irl.switcher.SwitcherLineKind
import com.streamwizard.irl.switcher.SwitcherSetup
import com.streamwizard.irl.switcher.switcherLine
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay

/**
 * The auto switcher's calm status in the live view (SWIRL-491), in a layer of its own: above the
 * chat when the whole line fits there, else right of the bottom-left column ([SwitcherPlacement]).
 * Nothing in the live view moves for it. Nothing while all is well. Asks for status frames while it
 * shows. While [calm] (locked or clean mode) no button, in the same place.
 */
@Composable
internal fun BoxScope.SwitcherStatusLine(switcher: AutoSwitcher, scenes: CloudObsScenes?, calm: Boolean, live: Boolean, chatKey: Any) {
    LifecycleStartEffect(switcher) {
        switcher.setLiveShown(true)
        onStopOrDispose { switcher.setLiveShown(false) }
    }
    val settings by switcher.settings.collectAsState()
    if (settings?.setup != SwitcherSetup.ON) return
    val frame by switcher.frame.collectAsState()
    val actedAt by switcher.actedAtMs.collectAsState()
    val releasing by switcher.releasing.collectAsState()
    val obs = scenes?.view?.collectAsState()?.value
    val obsScenes = remember(obs?.scenes) { obs?.scenes?.associate { it.uuid to it.name }.orEmpty() }
    var tick by remember { mutableIntStateOf(0) }
    val now = tick.let { SystemClock.elapsedRealtime() }
    val fresh = frame?.let { now - it.atMs < SWITCHER_STATUS_STALE_MS } == true
    // Once a second only while a frame (its countdown, going stale) or a timed hold needs it.
    val ticks = fresh || settings?.hold?.expiresAtMs != null
    LaunchedEffect(ticks) {
        while (ticks) {
            delay(1_000)
            tick++
        }
    }
    // Without frames the saved row says hold or not: read it again now and then, only while the screen is started.
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(fresh, owner) { if (!fresh) owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { switcher.refreshWhileNoFrames() } }
    val line = switcherLine(
        SwitcherLineInput(
            settings = settings,
            frame = frame?.status,
            frameAgeMs = frame?.let { now - it.atMs } ?: 0,
            nowMs = System.currentTimeMillis(),
            actedAgoMs = actedAt?.let { now - it },
            obsScenes = obsScenes,
            obsCurrentUuid = obs?.currentUuid,
            privacy = obs?.privacy?.holds == true,
            live = live,
        ),
    ) ?: return
    val onAction: ((SwitcherAction) -> Unit)? = if (calm) null else { a ->
        when (a) {
            is SwitcherAction.GoBack -> scenes?.switch(a.sceneUuid, hold = false)
            SwitcherAction.Release -> switcher.release()
        }
    }
    PlacedPlate(line, onAction, releasing, chatKey)
}

/** Picks the place and the parts from the live view's bounds, and draws the plate there. */
@Composable
private fun BoxScope.PlacedPlate(line: SwitcherLine, onAction: ((SwitcherAction) -> Unit)?, busy: Boolean, chatKey: Any) {
    val slot = LocalLiveSwitcher.current ?: return
    val density = LocalDensity.current
    val measure = rememberPartMeasure()
    var origin by remember { mutableStateOf<Offset?>(null) }
    var layerRight by remember { mutableStateOf(0f) }
    val rects = slot.rects.toMap()
    // Sized with the longest countdown and with the button (also while calm): the place holds while the line counts down.
    val forSize = line.copy(detail = line.detail?.replace(DIGITS, "88"))
    val wanted = 1 + (if (line.action != null) 1 else 0) + (if (line.detail != null) 1 else 0)
    val (gap, maxW, minW, padV, partGap) = with(density) { listOf(8.dp, PLATE_MAX_WIDTH, PLATE_MIN_WIDTH, PLATE_PAD_V, PLATE_GAP).map { it.toPx() } }
    fun parts(spot: SwitcherSpot) = fitParts(measure(forSize, spot.width), spot.height, padV, partGap)
    val above = aboveChatSpot(rects, gap, maxW)?.let { it to parts(it) }
    val beside = besideChatSpots(rects, layerRight, gap, maxW, minW).map { it to parts(it) }.maxByOrNull { it.second.count }
    // The place holds while the same kind of line shows, unless the chat or the orientation changes.
    var kept by remember(line.kind, chatKey, LocalConfiguration.current.orientation) { mutableStateOf<SwitcherPlace?>(null) }
    val known = origin != null && SwitcherMark.COLUMN in rects && SwitcherMark.STATUS in rects && SwitcherMark.TOP_ROW in rects
    val place = kept ?: choosePlace(above?.second, beside?.second, wanted).takeIf { known }
    SideEffect { if (kept == null && place != null) kept = place }
    val (spot, show) = when (place) {
        SwitcherPlace.ABOVE_CHAT -> above
        SwitcherPlace.BESIDE_CHAT -> beside
        null -> null
    } ?: (null to PlateParts.NONE)
    Layout(
        content = { if (spot != null && show.title) SwitcherPlate(line, onAction, busy, show) },
        modifier = Modifier.matchParentSize().onGloballyPositioned {
            origin = it.positionInRoot()
            layerRight = it.positionInRoot().x + it.size.width
        },
    ) { measurables, constraints ->
        val o = origin
        val placeable = measurables.firstOrNull()?.takeIf { spot != null && o != null }
            ?.measure(Constraints(maxWidth = spot!!.width.toInt().coerceAtLeast(0)))
        layout(constraints.maxWidth, constraints.maxHeight) {
            if (placeable != null && spot != null && o != null) {
                placeable.place((spot.left - o.x).toInt(), (spot.bottom - o.y).toInt() - placeable.height)
            }
        }
    }
}

/** Measures the plate's parts at a width (px), with the button when the line has one. */
@Composable
private fun rememberPartMeasure(): (SwitcherLine, Float) -> PartHeights {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(measurer, density) {
        { line, width ->
            with(density) {
                val inner = width - 2 * PLATE_PAD_H.toPx()
                fun height(text: String, style: TextStyle, w: Float) =
                    measurer.measure(text, style, constraints = Constraints(maxWidth = w.toInt().coerceAtLeast(1))).size.height.toFloat()
                PartHeights(
                    title = maxOf(TITLE_ICON.toPx(), height(line.title, TITLE_STYLE, inner - (TITLE_ICON + 8.dp).toPx())),
                    button = actionLabel(line.action)?.let { maxOf(48.dp.toPx(), height(it, TITLE_STYLE, inner - 28.dp.toPx()) + 24.dp.toPx()) },
                    detail = line.detail?.let { height(it, DETAIL_STYLE, inner) },
                )
            }
        }
    }
}

private fun actionLabel(action: SwitcherAction?): String? = when (action) {
    is SwitcherAction.GoBack -> "Go back to ${action.sceneName}"
    SwitcherAction.Release -> "Release"
    null -> null
}

/** The plate with the parts [show] says (the title first, then the detail, then the button). */
@Composable
internal fun SwitcherPlate(line: SwitcherLine, onAction: ((SwitcherAction) -> Unit)?, busy: Boolean = false, show: PlateParts = PlateParts.ALL) {
    if (!show.title) return
    val action = line.action?.takeIf { onAction != null }
    Column(
        Modifier.widthIn(max = PLATE_MAX_WIDTH).background(SwTheme.colors.scrim, RoundedCornerShape(Radius.lg))
            .padding(horizontal = PLATE_PAD_H, vertical = PLATE_PAD_V),
        verticalArrangement = Arrangement.spacedBy(PLATE_GAP),
    ) {
        // Only the title is announced: the countdown below changes every second.
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.semantics(mergeDescendants = true) {
                heading()
                liveRegion = LiveRegionMode.Polite
            },
        ) {
            Icon(ImageVector.vectorResource(line.kind.icon()), null, tint = SwTheme.colors.onScrim, modifier = Modifier.size(TITLE_ICON))
            Text(line.title, color = SwTheme.colors.onScrim, style = TITLE_STYLE)
        }
        if (show.detail && line.detail != null) Text(line.detail, color = SwTheme.colors.onScrim, style = DETAIL_STYLE)
        val label = actionLabel(action)
        if (show.button && action != null && onAction != null && label != null) {
            Text(
                label, color = OnLight, style = TITLE_STYLE,
                modifier = Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(Radius.lg))
                    .clickable(enabled = !busy, role = Role.Button) { onAction(action) }
                    .background(SwTheme.colors.onScrim.copy(alpha = if (busy) 0.6f else 1f), RoundedCornerShape(Radius.lg))
                    .padding(horizontal = 14.dp, vertical = 12.dp).wrapContentHeight(),
            )
        }
    }
}

private val DIGITS = Regex("\\d+")
private val TITLE_ICON = 18.dp
private val TITLE_STYLE = liveText(14, 700)
private val DETAIL_STYLE = liveText(13, 500)
private val PLATE_PAD_H = 14.dp
private val PLATE_PAD_V = 10.dp
private val PLATE_GAP = 6.dp
private val PLATE_MAX_WIDTH = 300.dp

/** Narrower than this right of the column, the line does not go there. */
private val PLATE_MIN_WIDTH = 160.dp

private fun SwitcherLineKind.icon(): Int = when (this) {
    SwitcherLineKind.STARTUP -> R.drawable.ic_switcher
    SwitcherLineKind.DEGRADED -> R.drawable.ic_switcher_degraded
    SwitcherLineKind.OFFLINE -> R.drawable.ic_switcher_offline
    SwitcherLineKind.PAUSED -> R.drawable.ic_switcher_paused
    SwitcherLineKind.HOLD -> R.drawable.ic_switcher_hold
}
