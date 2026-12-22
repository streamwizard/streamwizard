package com.streamwizard.irl.ui.screens.live.canvas

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.media.gl.PIP_ID
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.OverlayWebView
import com.streamwizard.irl.overlay.visibleRect
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.ScrimPlate
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/**
 * The layout canvas (SWIRL-65): the whole screen is the video frame of [frameAspect] (null: not
 * known yet, 16:9) with [preview] (the camera) under every overlay switched on, each drawn once
 * here as a muted WebView at its placement, stream overlays too (the preview leaves those out
 * while this is open, [LayoutCanvasControl.open]). A tap selects, a drag moves, a pinch resizes,
 * snapping to the centre lines and the frame's edges while [snap] (a switch in Settings,
 * saved through [onSnap]). SWIRL-515: the frame leaves room beside it for two rails of icon
 * buttons ([CanvasRail]): the layout's on the left, Done and the selected item's tools on the
 * right; each opens its flyout: a tool's beside the selected item, never on it. No live controls, and no camera gestures: the gesture layer covers the
 * preview. Saved at each gesture's end. SWIRL-514: on a phone with a camera pair the PiP is the
 * bottom item ([PIP_ID]), on or off: moved, sized, turned, cropped and faded as an overlay, its
 * shape and border too, [mirrorFront]: the front camera is drawn mirrored; the stage draws it (live while a finger moves it), else a placeholder.
 */
@Composable
internal fun LayoutCanvas(
    control: LayoutCanvasControl,
    overlays: List<Overlay>,
    frameAspect: Float?,
    snap: Boolean,
    onSnap: (Boolean) -> Unit,
    pip: PipControl? = null,
    pipState: PipState = PipState(),
    mirrorFront: Boolean = true,
    preview: @Composable () -> Unit,
) {
    BackHandler { control.close() }
    val aspect = frameAspect?.takeIf { it > 0f } ?: DEFAULT_ASPECT
    val look = pipState.settings.look
    val pipItem = pip?.takeIf { pipState.availability.pair != null }?.let { pipOverlay(look, aspect) }
    // The front picture is the small one unless swapped; the stage mirrors it in the preview only.
    val pipMirrored by rememberUpdatedState(mirrorFront && !pipState.settings.frontBig)
    val onPhone = overlays.filter { it.showOnPhone }
    // Under every overlay, as the stage draws it.
    val shown = listOfNotNull(pipItem) + onPhone
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    var drag by remember { mutableStateOf<Pair<String, Snapped>?>(null) }
    var dragEnded by remember { mutableStateOf(false) }
    // The dragged place stays drawn until the saved list has it: no frame of the old place in between.
    LaunchedEffect(shown, dragEnded) {
        val d = drag ?: return@LaunchedEffect
        // Saved, or its overlay left the layout meanwhile: nothing left to draw it for.
        val saved = shown.firstOrNull { it.id == d.first }
        if (dragEnded && (saved == null || saved.placed == d.second.placement.clamped())) {
            drag = null
            dragEnded = false
        }
    }
    // SWIRL-515: one flyout open at a time; crop's also makes the selected item's edges grab drags.
    var flyout by rememberSaveable { mutableStateOf<Flyout?>(null) }
    var layoutDialog by remember { mutableStateOf<LayoutDialog?>(null) }
    BackHandler(flyout != null) { flyout = null }
    // A new selection closes the old one's tool.
    fun select(id: String?) {
        if (id == selectedId) return
        selectedId = id
        if (flyout?.tool == true) flyout = null
    }
    val cropping = flyout == Flyout.CROP
    // The gestures in words when the canvas opens with nothing selected: gone after a few seconds or at the first touch.
    var hint by remember { mutableStateOf(selectedId == null) }
    LaunchedEffect(Unit) {
        delay(HINT_MS)
        hint = false
    }
    // Picked in Layers: a drag on it moves it even under another item, until the next tap on the canvas.
    var keepPicked by remember { mutableStateOf(false) }
    fun canvasSelect(id: String?) {
        keepPicked = false
        select(id)
    }
    val latestSnap by rememberUpdatedState(snap)
    val latestCropping by rememberUpdatedState(cropping)
    val drawn = shown.map { o -> drag?.takeIf { it.first == o.id }?.let { o.copy(placement = it.second.placement) } ?: o }
    val selected = drawn.firstOrNull { it.id == selectedId }
    // The selected item left the layout (another layout picked, removed elsewhere): its tool goes too.
    LaunchedEffect(selected == null) { if (selected == null && flyout?.tool == true) flyout = null }
    val snackbar = remember { SnackbarHostState() }
    // As in Settings: a newer note replaces the one on screen, Undo runs the editor's restore.
    LaunchedEffect(control.editor) {
        control.editor.messages.flow.collectLatest { m ->
            val result = snackbar.showSnackbar(m.text, m.actionLabel, duration = if (m.action != null) SnackbarDuration.Long else SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed) m.action?.invoke()
        }
    }
    // As drawn: a quick second gesture starts from the place still being saved, not the old one.
    val latestDrawn by rememberUpdatedState(drawn)
    // The PiP follows the finger in the stage's picture too; saved only at the end, as an overlay.
    fun preview(id: String, s: Snapped) {
        drag = id to s
        dragEnded = false
        if (id == PIP_ID) pip?.setPlacement(s.placement, save = false)
    }
    fun place(id: String, placement: OverlayPlacement) = if (id == PIP_ID) pip?.setPlacement(placement) else control.place(id, placement)
    fun endDrag() {
        drag?.let { (id, s) -> place(id, s.placement) }
        dragEnded = true
    }
    // A tap on nothing else closes the open flyout; crop stays, its edges are on the frame.
    // One TalkBack group: the left rail, the frame, the right rail, each flyout right after its button.
    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black).semantics { isTraversalGroup = true }
            .pointerInput(Unit) { awaitEachGesture { awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial); hint = false } }
            .pointerInput(Unit) { detectTapGestures { flyout = flyout?.takeIf { it == Flyout.CROP } } }) {
        val fit = fitFrame(maxWidth.value, maxHeight.value, aspect, RAIL_ROOM.value)
        val vertical = fit.railsVertical
        val gutter = if (vertical) (maxWidth - fit.width.dp) / 2 else (maxHeight - fit.height.dp) / 2
        BoxWithConstraints(Modifier.align(Alignment.Center).size(fit.width.dp, fit.height.dp)) {
            preview()
            if (!control.cameraOn) Checkerboard(Modifier.matchParentSize())
            // Muted and outside the stream mix: the stream's own pages keep its sound.
            for (o in drawn) {
                if (o.id != PIP_ID) {
                    key(o.id) { OverlayWebView(o.copy(muted = true), mix = null, modifier = Modifier.matchParentSize()) }
                } else if (!(pipState.active && pipState.mixedPreview && control.cameraOn)) {
                    val r = visibleRect(o, aspect)
                    PipPlaceholder(
                        look.copy(placement = o.placed),
                        maxWidth * r.left,
                        maxHeight * r.top,
                        maxWidth * (r.right - r.left),
                        maxHeight * (r.bottom - r.top),
                        minOf(maxWidth, maxHeight),
                        if (pipState.on) "Picture-in-picture" else "Picture-in-picture: off",
                    )
                }
            }
            drag?.takeIf { !dragEnded }?.second?.let { SnapGuides(it) }
            // Kept in the frame: an item past its edge must not draw its outline over the rails.
            if (selected != null) {
                val r = visibleRect(selected, aspect)
                val box = FrameBox(maxWidth * r.left, maxHeight * r.top, maxWidth * (r.right - r.left), maxHeight * (r.bottom - r.top))
                Box(Modifier.matchParentSize().clipToBounds()) {
                    SelectionOutline(selected, box, cropping)
                    NamePill(selected.name, box.x, box.y)
                }
            }
            Box(
                Modifier.matchParentSize().canvasGestures(
                    aspect,
                    // The PiP wins where it is: a full-frame overlay above it would leave it no place to grab.
                    shown = { latestDrawn.sortedBy { it.id == PIP_ID } },
                    snap = { latestSnap },
                    selected = { selectedId },
                    cropping = { selectedId?.takeIf { latestCropping } },
                    cropMirrored = { selectedId == PIP_ID && pipMirrored },
                    keepSelected = { keepPicked },
                    onSelect = ::canvasSelect,
                    onDrag = ::preview,
                    onDragEnd = ::endDrag,
                ),
            )
            // TalkBack cannot drag: each overlay is a node it can select; the right rail's buttons act on it.
            // shortcut: the nodes ignore the turn (TalkBack only needs one to select); crop has no TalkBack way, its Reset does
            for ((i, o) in talkBackOrder(drawn, aspect).withIndex()) {
                val r = visibleRect(o, aspect)
                Box(
                    Modifier.offset(maxWidth * r.left, maxHeight * r.top).size(maxWidth * (r.right - r.left), maxHeight * (r.bottom - r.top))
                        .padding(i.dp) // a rim of one just as big stays uncovered below
                        // shortcut: two under 48 dp on the same centre still cover each other, Layers reaches both; fix if that turns up
                        .clearAndSetSemantics {
                            contentDescription = if (o.id == PIP_ID) o.name else "${o.name} overlay"
                            this.selected = o.id == selectedId
                            onClick("Select") { canvasSelect(o.id); true }
                        },
                )
            }
            // An empty layout: its one action in the middle, in the light fill as Done.
            if (shown.isEmpty()) {
                PlateButton("Add overlay", { flyout = Flyout.ADD }, Modifier.align(Alignment.Center), icon = Icons.Filled.Add, background = SwTheme.colors.onScrim, color = OnLight)
            }
            if (hint && selected == null && shown.isNotEmpty()) {
                ScrimPlate(Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp)) {
                    Text("Tap an item to edit it. Drag to move, drag a corner or pinch to resize, twist to turn.", color = SwTheme.colors.onScrim, style = liveText(13, 600))
                }
            }
        }
        val layouts by control.layouts.state.collectAsState()
        val left = layoutRail(
            control, layouts, overlays, snap, onSnap, pip?.takeIf { pipItem != null }, pipState,
            layers = { LayersList(drawn, selectedId, { select(it); keepPicked = true }, control::moveNextTo) },
            onPicked = { flyout = null },
            onDialog = { layoutDialog = it },
        )
        val tools = when {
            selected == null -> emptyList()
            selected.id == PIP_ID -> pipTools(
                look.copy(placement = selected.placed),
                cropping,
                onEdit = {
                    drag = PIP_ID to Snapped(it.placement)
                    dragEnded = false
                    pip?.setLook(it, save = false)
                },
                // Also on a slider's dispose: only the PiP's own edit is saved, never another item's drag.
                onEditEnd = {
                    if (drag?.first == PIP_ID) {
                        pip?.saveLook()
                        dragEnded = true
                    }
                },
                onSet = { pip?.setLook(it) },
                pipOn = pipState.on,
                frontBig = pipState.settings.frontBig,
                onSwap = { pip?.swap() },
                aspect = aspect,
                recentColours = pipState.settings.recentColours, onUsedColour = { pip?.rememberColour(it) }, mirrored = pipMirrored,
            )
            // Also on a slider's dispose: only this overlay's own edit is saved, never another item's drag.
            else -> overlayTools(selected, control, aspect, cropping, { preview(selected.id, Snapped(it)) }, { if (drag?.first == selected.id) endDrag() }) { select(null) }
        }
        // Done first, always in the light fill; then the selected item's tools, three and three.
        val right = listOf(RailItem("Done", vectorIcon(Icons.Filled.Check), filled = true, onClick = control::close)) + tools
        val railLength = (if (vertical) maxHeight else maxWidth).value
        val leftSplit = if (railFits(railLength, LEFT_SPLIT, left.size - LEFT_SPLIT)) LEFT_SPLIT else left.size
        val rightSplit = minOf(right.size, 3).let { if (railFits(railLength, it, right.size - it)) it else right.size }
        val toggle = { f: Flyout -> flyout = f.takeIf { it != flyout } }
        val railMod = if (vertical) Modifier.width(gutter).fillMaxHeight() else Modifier.height(gutter).fillMaxWidth()
        CanvasRail(left, leftSplit, end = false, vertical, flyout, toggle, railMod.align(if (vertical) Alignment.CenterStart else Alignment.TopCenter))
        CanvasRail(right, rightSplit, end = true, vertical, flyout, toggle, railMod.align(if (vertical) Alignment.CenterEnd else Alignment.BottomCenter))
        // A tool's panel keeps off the selected item as drawn (turned, mid-drag), its corner handles and name.
        val frameBox = Rect(Offset((maxWidth.value - fit.width) / 2, (maxHeight.value - fit.height) / 2), Size(fit.width, fit.height))
        val itemBox = selected?.takeIf { flyout?.tool == true }?.let { itemBounds(it, aspect, frameBox, GRAB_DISTANCE.value, NAME_RISE.value, quarters = flyout == Flyout.TURN) }
        flyout?.let { f -> key(f) { OpenFlyout(f, left to leftSplit, right to rightSplit, vertical, gutter, itemBox) { flyout = null } } }
        // Last, so a note (Undo too) shows over the rails and an open flyout; at the frame's foot.
        Box(Modifier.align(Alignment.Center).size(fit.width.dp, fit.height.dp)) {
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp))
        }
        LayoutDialogs(layoutDialog, control.layouts) { layoutDialog = null }
    }
}

/** The left rail's near group: Layouts, Add overlay and Refresh; Layers and Settings at the far end. */
private const val LEFT_SPLIT = 3

/** The selected item's name, on a small plate at its top left corner (above it when there is room), kept inside the frame. */
@Composable
private fun BoxScope.NamePill(name: String, x: Dp, y: Dp) {
    Text(
        name, color = SwTheme.colors.onScrim, style = liveText(12, 600), maxLines = 1,
        modifier = Modifier.matchParentSize()
            .layout { m, c ->
                val p = m.measure(c.copy(minWidth = 0, minHeight = 0))
                layout(c.maxWidth, c.maxHeight) { p.place(x.roundToPx().coerceIn(0, (c.maxWidth - p.width).coerceAtLeast(0)), (y - NAME_RISE).coerceAtLeast(0.dp).roundToPx()) }
            }
            .widthIn(max = 200.dp)
            .background(SwTheme.colors.scrim, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 3.dp)
            .clearAndSetSemantics { },
    )
}

/** How far above the item its name plate sits. */
private val NAME_RISE = 26.dp

/** How long the gesture hint stays when nothing touches the canvas. */
private const val HINT_MS = 4_000L

/** No preview size yet (no camera permission): the usual stream shape. */
private const val DEFAULT_ASPECT = 16f / 9f

private data class FrameBox(val x: Dp, val y: Dp, val w: Dp, val h: Dp)

/** Camera off: the usual "transparent" pattern, so what the overlays leave see-through shows as such. */
@Composable
private fun Checkerboard(modifier: Modifier) {
    Canvas(modifier.background(CHECKER_LIGHT)) {
        val cell = CHECKER_CELL.toPx()
        val cols = (size.width / cell).toInt() + 1
        val rows = (size.height / cell).toInt() + 1
        for (r in 0 until rows) for (c in r % 2 until cols step 2) {
            drawRect(CHECKER_DARK, Offset(c * cell, r * cell), Size(cell, cell))
        }
    }
}

private val CHECKER_CELL = 12.dp
private val CHECKER_LIGHT = Color(0xFFFFFFFF)
private val CHECKER_DARK = Color(0xFFCCCCCC)

/**
 * Light and dark rings, readable over any picture, turned with the overlay, with a bracket on each
 * corner. While [cropping] the light ring is dashed and each edge has a bar to grab: the mode shows
 * in shape as well as in the open Crop tool. The name and stream state are on the edit bar, so the
 * outline covers none of the overlay.
 */
@Composable
private fun SelectionOutline(o: Overlay, box: FrameBox, cropping: Boolean) {
    val light = SwTheme.colors.onScrim
    Box(
        Modifier.offset(box.x, box.y).size(box.w, box.h).graphicsLayer { rotationZ = o.placed.rotation }.drawBehind {
            val dark = Color.Black.copy(alpha = 0.6f)
            // Every stroke inside the box: the frame's clip does not thin it on an item at the edge.
            val ring = 4.dp.toPx()
            drawRect(dark, Offset(ring / 2, ring / 2), Size(size.width - ring, size.height - ring), style = Stroke(ring))
            val inset = 1.dp.toPx()
            val dash = if (cropping) PathEffect.dashPathEffect(floatArrayOf(8.dp.toPx(), 6.dp.toPx())) else null
            drawRect(light, Offset(inset, inset), Size(size.width - 2 * inset, size.height - 2 * inset), style = Stroke(2.dp.toPx(), pathEffect = dash))
            if (!cropping) cornerBrackets(light, dark)
        },
    ) {
        if (cropping) {
            val handle = RoundedCornerShape(4.dp)
            for (a in listOf(Alignment.CenterStart, Alignment.CenterEnd)) Box(Modifier.align(a).size(8.dp, 40.dp).background(light, handle).border(1.dp, Color.Black, handle))
            for (a in listOf(Alignment.TopCenter, Alignment.BottomCenter)) Box(Modifier.align(a).size(40.dp, 8.dp).background(light, handle).border(1.dp, Color.Black, handle))
        }
    }
}

/** An L on each corner, light over a dark edge: "selected, ready to move and resize"; a drag on one resizes (SWIRL-515). */
private fun DrawScope.cornerBrackets(light: Color, dark: Color) {
    val len = minOf(BRACKET.toPx(), size.width / 3, size.height / 3)
    // In by half the dark stroke (square caps too), so the frame's clip leaves them whole.
    val i = 3.dp.toPx()
    val w = size.width - i
    val h = size.height - i
    val corners = listOf(
        Triple(Offset(i, i), 1f, 1f), Triple(Offset(w, i), -1f, 1f),
        Triple(Offset(i, h), 1f, -1f), Triple(Offset(w, h), -1f, -1f),
    )
    for ((stroke, colour) in listOf(6.dp.toPx() to dark, 3.dp.toPx() to light)) {
        for ((c, dx, dy) in corners) {
            val path = Path().apply {
                moveTo(c.x + dx * len, c.y)
                lineTo(c.x, c.y)
                lineTo(c.x, c.y + dy * len)
            }
            drawPath(path, colour, style = Stroke(stroke, cap = StrokeCap.Square))
        }
    }
}

private val BRACKET = 18.dp

/** The centre lines a drag snapped to: a light line on a dark edge, seen over any picture. */
@Composable
private fun SnapGuides(s: Snapped) {
    val light = SwTheme.colors.onScrim
    Canvas(Modifier.fillMaxSize()) {
        val dark = Color.Black.copy(alpha = 0.6f)
        for ((stroke, colour) in listOf(4.dp.toPx() to dark, 2.dp.toPx() to light)) {
            if (s.centreX) drawLine(colour, Offset(size.width / 2, 0f), Offset(size.width / 2, size.height), stroke)
            if (s.centreY) drawLine(colour, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), stroke)
        }
    }
}
