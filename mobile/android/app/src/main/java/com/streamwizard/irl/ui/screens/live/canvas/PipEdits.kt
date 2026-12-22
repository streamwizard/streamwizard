package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.streamwizard.irl.ui.screens.live.OnLight
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.roundToInt
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.ui.screens.live.liveText

/** The border colours with a name (SWIRL-514): named, so no one has to tell them apart by colour. */
internal val PIP_BORDER_COLOURS = listOf("White" to 0xFFFAFAFAL, "Black" to 0xFF0A0A0AL, "Purple" to 0xFF9E7AFFL, "Yellow" to 0xFFFFB900L)

/** The border colour's name: "None", a preset's, or "Custom". */
internal fun borderName(argb: Long?): String = if (argb == null) "None" else PIP_BORDER_COLOURS.firstOrNull { it.second == argb }?.first ?: "Custom"

/** The border tool's words: "No border", "White border", a custom one by its name ("Light purple border"). */
internal fun borderToolLabel(argb: Long?): String = when (val n = borderName(argb)) {
    "None" -> "No border"
    "Custom" -> "${hueName(argb!!)} border"
    else -> "$n border"
}

/** The border width in a word, next to its slider (a fraction of the short side means little to read). */
internal fun borderWidthName(w: Float): String = when {
    w < 0.008f -> "Thin"
    w < 0.016f -> "Medium"
    else -> "Thick"
}

/** The Look tool's state for TalkBack: shape, corners and border in words ("Square, corners 24%, black border"). */
internal fun lookState(look: PipLook): String {
    val tile = shapeTile(look.shape)
    val corners = when (val w = cornerWord(look.radius)) {
        "Sharp" -> "sharp corners, "
        "Round" -> "round corners, "
        else -> "corners $w, "
    }.takeIf { tile != ShapeTile.CIRCLE }.orEmpty()
    return "${tile.label}, $corners${borderToolLabel(look.border).lowercase()}"
}

/** The Look panel's shapes (SWIRL-515): the stream's shape and the square with a Corners slider, and the circle. */
internal enum class ShapeTile(val label: String) { WIDE("Wide"), SQUARE("Square"), CIRCLE("Circle") }

internal fun shapeTile(s: PipShape) = when (s) {
    PipShape.CIRCLE -> ShapeTile.CIRCLE
    PipShape.ROUNDED_SQUARE -> ShapeTile.SQUARE
    PipShape.SQUARE_CORNERS, PipShape.ROUNDED -> ShapeTile.WIDE
}

/** [t]'s shape; the corners stay as set between Wide and Square, and come back after the circle. */
internal fun PipLook.withTile(t: ShapeTile): PipLook {
    if (shapeTile(shape) == t) return this
    val corners = cornerRadius ?: shape.radius.takeIf { shape != PipShape.CIRCLE }
    val s = when (t) {
        ShapeTile.WIDE -> PipShape.ROUNDED
        ShapeTile.SQUARE -> PipShape.ROUNDED_SQUARE
        ShapeTile.CIRCLE -> PipShape.CIRCLE
    }
    return copy(shape = s, cornerRadius = corners)
}

/** The corner radius in a word: "Sharp", "Round", else how round in percent ("24%"). */
internal fun cornerWord(r: Float): String = when {
    r <= 0.005f -> "Sharp"
    r >= PipLook.MAX_RADIUS - 0.005f -> "Round"
    else -> "${(r / PipLook.MAX_RADIUS * 100).roundToInt()}%"
}

/**
 * The selected PiP's tools on the right rail (SWIRL-514, SWIRL-515), as an overlay's
 * ([overlayTools]) plus its look and the camera swap: Crop, Opacity | Turn, Look, Swap cameras.
 * [look]: as drawn; while [cropping] only Crop and Reset crop. Sliders preview through [onEdit]
 * and save at [onEditEnd]; buttons save at once ([onSet]). Swap ([onSwap]) only while [pipOn];
 * [frontBig]: which camera is big now; [aspect]: the frame's. [recentColours]: the colour picker's, a used one to [onUsedColour];
 * [mirrored]: its picture is drawn mirrored here (the front camera).
 */
internal fun pipTools(
    look: PipLook,
    cropping: Boolean,
    onEdit: (PipLook) -> Unit,
    onEditEnd: () -> Unit,
    onSet: (PipLook) -> Unit,
    pipOn: Boolean,
    frontBig: Boolean,
    onSwap: () -> Unit,
    aspect: Float,
    recentColours: List<Long> = emptyList(),
    onUsedColour: (Long) -> Unit = {},
    mirrored: Boolean = false,
): List<RailItem> {
    val p = look.placement
    val set = { q: OverlayPlacement -> onSet(look.copy(placement = q)) }
    if (cropping) return cropTools(pipOverlay(look, aspect), aspect, mirrored, set)
    return listOf(
        cropTool(false),
        opacityTool(p, { onEdit(look.copy(placement = it)) }, onEditEnd),
        turnTool(p, home = pipHome(look, aspect), set),
        // Shape and border in one tool: its icon is the shape itself; TalkBack hears both in words.
        RailItem("Look", { ShapeMark(look.shape.square, look.radius, it) }, Flyout.LOOK, state = lookState(look), panel = { LookPanel(look, recentColours, onEdit, onEditEnd, onSet, onUsedColour) }),
        RailItem(
            if (pipOn) "Swap cameras" else "Swap cameras (turn picture-in-picture on first)",
            drawableIcon(R.drawable.ic_live_switch_camera),
            state = if (frontBig) "Front camera big" else "Back camera big",
            actionLabel = "Swap",
            enabled = pipOn,
            onClick = onSwap,
        ),
    )
}

/**
 * Where Reset position puts the PiP: the default corner (bottom right) [PipLayout.MARGIN] in, for
 * the size, crop and turn it has now, so all of it stays in the frame of [aspect] (as [PipLook.of]).
 * An uncropped circle looks the same at any turn: its turn is left out. Clamped: a big turned PiP
 * that cannot fit goes as far as the centre may, and Reset position does not stay lit for nothing.
 */
internal fun pipHome(look: PipLook, aspect: Float): OverlayPlacement {
    val p = look.placement
    val round = look.shape == PipShape.CIRCLE && !p.hasCrop
    val (hw, hh) = turnedHalf(pipOverlay(if (round) look.copy(placement = p.copy(rotation = 0f)) else look, aspect), aspect)
    return p.copy(cx = 1f - PipLayout.MARGIN - hw, cy = 1f - PipLayout.MARGIN - hh).clamped()
}

/** Shape tiles, the Corners slider (not for the circle), then the border. */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
private fun LookPanel(look: PipLook, recent: List<Long>, onEdit: (PipLook) -> Unit, onEditEnd: () -> Unit, onSet: (PipLook) -> Unit, onUsed: (Long) -> Unit) {
    val tile = shapeTile(look.shape)
    PanelLabel("Shape")
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // Each tile drawn with the corners it would get.
        for (t in ShapeTile.entries) IconTile(t.label, t == tile, { onSet(look.withTile(t)) }) { ShapeMark(t != ShapeTile.WIDE, look.withTile(t).radius, it) }
    }
    if (tile != ShapeTile.CIRCLE) {
        PanelLabel("Corners")
        PanelSlider("Corners", look.radius, 0f..PipLook.MAX_RADIUS, cornerWord(look.radius), { onEdit(look.copy(cornerRadius = it)) }, onEditEnd)
    }
    BorderPanel(look, recent, onEdit, onEditEnd, onSet, onUsed)
}

/** Colour swatches (none, the presets, Custom); with Custom the colour picker; with a border its width. */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
private fun BorderPanel(look: PipLook, recent: List<Long>, onEdit: (PipLook) -> Unit, onEditEnd: () -> Unit, onSet: (PipLook) -> Unit, onUsed: (Long) -> Unit) {
    // Custom stays picked while a drag passes a preset's exact colour, so the picker does not vanish under the finger.
    var customPicked by remember { mutableStateOf(borderName(look.border) == "Custom") }
    val name = if (customPicked && look.border != null) "Custom" else borderName(look.border)
    PanelLabel(if (name == "Custom") "Border: ${hueName(look.border!!).lowercase()}" else "Border: ${name.lowercase()}")
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Swatch("No border", null, name == "None") { customPicked = false; onSet(look.copy(border = null)) }
        for ((n, argb) in PIP_BORDER_COLOURS) Swatch(n, SolidColor(Color(argb)), name == n) { customPicked = false; onSet(look.copy(border = argb)) }
        val custom = look.border.takeIf { name == "Custom" }
        Swatch("Custom colour", custom?.let { SolidColor(Color(it)) } ?: HUE_WHEEL, name == "Custom") {
            if (name != "Custom") {
                customPicked = true
                onSet(look.copy(border = hueColour(CUSTOM_START_HUE)))
            }
        }
    }
    val argb = look.border ?: return
    if (name == "Custom") ColourPicker(argb, recent, { onEdit(look.copy(border = it)) }, onEditEnd, { onSet(look.copy(border = it)) }, onUsed)
    PanelLabel("Width")
    PanelSlider("Width", look.borderWidth, PipLook.MIN_BORDER_WIDTH..PipLook.MAX_BORDER_WIDTH, borderWidthName(look.borderWidth), { onEdit(look.copy(borderWidth = it)) }, onEditEnd)
}

/** Where Custom starts: a cyan, far from every preset. */
private const val CUSTOM_START_HUE = 190f

/** Custom before it is picked: every hue, so it reads as "any colour". */
private val HUE_WHEEL by lazy { Brush.sweepGradient(listOf(0f, 60f, 120f, 180f, 240f, 300f, 360f).map { Color(hueColour(it)) }) }

/**
 * A border colour to pick: a 36 dp dot of [fill] (null: none, a crossed circle) in a 48 dp
 * target, ringed so black and white show on the dark card. Picked: an outer ring and a check.
 */
@Composable
internal fun Swatch(name: String, fill: Brush?, picked: Boolean, onClick: () -> Unit) {
    val light = SwTheme.colors.onScrim
    Box(
        Modifier.size(48.dp).clip(CircleShape)
            .let { if (picked) it.border(2.dp, light, CircleShape) else it }
            .selectable(picked, role = Role.RadioButton, onClick = onClick)
            .semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(36.dp).clip(CircleShape).let { if (fill != null) it.background(fill) else it }.border(1.5.dp, light.copy(alpha = 0.5f), CircleShape)
                .drawBehind { if (fill == null && !picked) drawLine(light.copy(alpha = 0.7f), Offset(size.width * 0.2f, size.height * 0.8f), Offset(size.width * 0.8f, size.height * 0.2f), 2.dp.toPx()) },
        )
        if (picked) {
            val dark = fill is SolidColor && fill.value.luminance() > 0.5f
            Icon(Icons.Filled.Check, null, tint = if (dark) OnLight else light, modifier = Modifier.size(20.dp))
        }
    }
}

/** The PiP's outline in [colour]: [square] or the stream's shape, corners [radius] of the short side. */
@Composable
private fun ShapeMark(square: Boolean, radius: Float, colour: Color) {
    val (w, h) = if (square) 18.dp to 18.dp else 26.dp to 16.dp
    Box(Modifier.size(w, h).border(2.dp, colour, RoundedCornerShape(minOf(w, h) * radius)))
}

/**
 * The PiP drawn by the canvas when the stage does not draw it (PiP off, the camera hidden, no
 * mixed preview): its place, shape, border, turn and opacity over a grey fill, with the PiP icon
 * and [label] (says "off" when it is).
 */
@Composable
internal fun PipPlaceholder(look: PipLook, x: Dp, y: Dp, w: Dp, h: Dp, frameShort: Dp, label: String) {
    val shape = RoundedCornerShape(minOf(w, h) * look.radius)
    val p = look.placement
    Box(
        Modifier.offset(x, y).size(w, h).graphicsLayer { rotationZ = p.rotation; alpha = p.opacity }
            .clip(shape).background(PLACEHOLDER_FILL)
            .let { m -> look.border?.let { m.border(frameShort * look.borderWidth, Color(it), shape) } ?: m },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            if (h >= 64.dp) Icon(painterResource(R.drawable.ic_live_pip), null, tint = PLACEHOLDER_TEXT, modifier = Modifier.size(24.dp))
            Text(label, color = PLACEHOLDER_TEXT, style = liveText(12, 600), maxLines = 2, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 4.dp))
        }
    }
}

private val PLACEHOLDER_FILL = Color(0xFF404040)
private val PLACEHOLDER_TEXT = Color(0xFFFAFAFA)
