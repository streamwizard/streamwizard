package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.res.painterResource
import com.streamwizard.irl.R
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayPlacement
import kotlin.math.roundToInt

/**
 * The selected overlay's tools on the right rail (SWIRL-65, SWIRL-513, SWIRL-515): Crop, Opacity
 * | Turn (90° and Reset position), In stream or Phone only, Remove; while [cropping] only Crop
 * and Reset crop ([cropTools]). The order is in Layers. The
 * slider previews through [onEdit] and saves at [onEditEnd], as a drag does; the buttons save at
 * once. [onDone] clears the selection when it leaves the layout.
 */
internal fun overlayTools(
    o: Overlay,
    control: LayoutCanvasControl,
    aspect: Float,
    cropping: Boolean,
    onEdit: (OverlayPlacement) -> Unit,
    onEditEnd: () -> Unit,
    onDone: () -> Unit,
): List<RailItem> {
    val p = o.placed
    if (cropping) return cropTools(o, aspect) { control.place(o.id, it) }
    return listOf(
        cropTool(false),
        opacityTool(p, onEdit, onEditEnd),
        turnTool(p, home = OverlayPlacement()) { control.place(o.id, it) },
        // The state in its name and icon: a stream mark or a phone.
        RailItem(
            if (o.inStream) "In stream" else "Phone only",
            drawableIcon(if (o.inStream) R.drawable.ic_stat_streaming else R.drawable.ic_smartphone),
            actionLabel = if (o.inStream) "Show on the phone only" else "Send with stream",
        ) { control.editor.setInStream(o.id, !o.inStream) },
        // Off in this layout only; deleting an overlay from the app is in Settings > Overlays.
        RailItem("Remove", drawableIcon(R.drawable.ic_visibility_off), actionLabel = "Remove from this layout") {
            control.editor.setShown(o.id, false)
            onDone()
        },
    )
}

/** Crop: while open ([on]) the selected item's edges grab drags. No panel: the frame's edges stay free for the handles. */
internal fun cropTool(on: Boolean) = RailItem(if (on) "Crop: drag an edge" else "Crop", drawableIcon(R.drawable.ic_canvas_crop), Flyout.CROP)

/** The rail while cropping [o] (in a frame of [aspect]): Crop (open; a tap ends it) and Reset crop, the whole page where it was. [mirrored]: drawn mirrored ([croppedBy]). [onSet] saves at once. */
internal fun cropTools(o: Overlay, aspect: Float, mirrored: Boolean = false, onSet: (OverlayPlacement) -> Unit) = listOf(
    cropTool(true),
    RailItem("Reset crop", vectorIcon(Icons.Filled.Refresh), enabled = o.placed.hasCrop) { onSet(uncropped(o, aspect, mirrored)) },
)

/** Opacity: a slider that previews through [onEdit] and saves at [onEditEnd]. Faded, its name says how much. */
internal fun opacityTool(p: OverlayPlacement, onEdit: (OverlayPlacement) -> Unit, onEditEnd: () -> Unit) =
    RailItem(opacityLabel(p), drawableIcon(R.drawable.ic_canvas_opacity), Flyout.OPACITY, panel = { OpacityPanel(p, onEdit, onEditEnd) })

@Composable
private fun OpacityPanel(p: OverlayPlacement, onEdit: (OverlayPlacement) -> Unit, onEditEnd: () -> Unit) {
    PanelSlider("Opacity", p.opacity, OverlayPlacement.MIN_OPACITY..1f, percent(p.opacity), { onEdit(p.copy(opacity = it).clamped()) }, onEditEnd)
}

/** Turn: a quarter at a time, and back to [home]'s place at the size it has ([homed]). [onSet] saves at once. */
internal fun turnTool(p: OverlayPlacement, home: OverlayPlacement, onSet: (OverlayPlacement) -> Unit) = RailItem("Turn", drawableIcon(R.drawable.ic_canvas_rotate), Flyout.TURN, panel = {
    PanelButton("Turn 90°", painterResource(R.drawable.ic_canvas_rotate), enabled = true) { onSet(p.nextQuarter()) }
    PanelButton("Reset position", rememberVectorPainter(Icons.Filled.Refresh), enabled = p.homed(home) != p) {
        onSet(p.homed(home))
    }
})

/** Reset position: back to [home]'s centre; size, crop, turn and opacity stay. */
internal fun OverlayPlacement.homed(home: OverlayPlacement) = copy(cx = home.cx, cy = home.cy)

/** "Opacity" at full, else with its value: a faded item says so in its tool's name. */
internal fun opacityLabel(p: OverlayPlacement): String = if (p.opacity >= 1f) "Opacity" else "Opacity ${percent(p.opacity)}"

private fun percent(f: Float) = "${(f * 100).roundToInt()}%"

internal val OverlayPlacement.hasCrop get() = cropLeft > 0f || cropTop > 0f || cropRight > 0f || cropBottom > 0f
