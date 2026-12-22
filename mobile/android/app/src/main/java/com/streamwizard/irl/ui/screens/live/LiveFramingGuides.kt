package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

/** Safe-margin inset on each side, as a fraction of the preview. */
private const val SAFE_INSET = 0.05f

private val LINE = Color.White.copy(alpha = 0.55f)
private val SHADOW = Color.Black.copy(alpha = 0.35f)

/**
 * Framing guides (SWIRL-121): rule-of-thirds lines and a 5% safe-margin box over the camera
 * preview. UI layer only: nothing here reaches the encoder surface. No pointer input, so
 * taps and pinch go through to the preview below.
 */
@Composable
internal fun LiveFramingGuides(modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val px = 1.dp.toPx()
        // Shadow first, one pixel down-right, so the white lines still show on bright scenes.
        guides(SHADOW, px, Offset(px, px))
        guides(LINE, px, Offset.Zero)
    }
}

private fun DrawScope.guides(color: Color, width: Float, shift: Offset) {
    val w = size.width
    val h = size.height
    for (i in 1..2) {
        drawLine(color, Offset(w * i / 3, 0f) + shift, Offset(w * i / 3, h) + shift, width)
        drawLine(color, Offset(0f, h * i / 3) + shift, Offset(w, h * i / 3) + shift, width)
    }
    drawRect(
        color,
        topLeft = Offset(w * SAFE_INSET, h * SAFE_INSET) + shift,
        size = Size(w * (1 - 2 * SAFE_INSET), h * (1 - 2 * SAFE_INSET)),
        style = Stroke(width),
    )
}
