package com.streamwizard.irl.ui.screens.live

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/** Where a sheet grows from: the spot of the plate that opened it (SWIRL-318). */
internal enum class SheetAnchor(val alignment: Alignment, val origin: TransformOrigin) {
    /** The mic meter, bottom centre. */
    BottomCenter(Alignment.BottomCenter, TransformOrigin(0.5f, 1f)),

    /** The links plate, bottom start. */
    BottomStart(Alignment.BottomStart, TransformOrigin(0f, 1f)),

    /** The phone plate's Cloud OBS chip, top end (SWIRL-419). */
    TopEnd(Alignment.TopEnd, TransformOrigin(1f, 0f)),
}

/** Lighter than a full dim, so the camera picture stays visible around the sheet; the solid panel keeps its text readable. */
private val SHEET_SCRIM = Color.Black.copy(alpha = 0.55f)
internal val SHEET_WIDTH = 360.dp
private const val ENTER_MS = 200
private const val EXIT_MS = 150

// Material 3 emphasized easings: in decelerates into place, out accelerates away.
private val EmphasizedDecelerate = CubicBezierEasing(0.05f, 0.7f, 0.1f, 1f)
private val EmphasizedAccelerate = CubicBezierEasing(0.3f, 0f, 0.8f, 0.15f)

/** Keeps the last shown value, so the exit animation still has content when the caller's value went null. */
private class Held<T>(var value: T? = null)

/**
 * A sheet over the live view, open while [value] is not null; [content] gets the last non-null
 * value. It grows from [anchor] over a light scrim; a tap on the scrim, the X or back closes it.
 * The scrim covers the whole screen, the rail too: a tap anywhere outside the sheet closes it first.
 */
@Composable
internal fun <T : Any> BoxScope.LiveSheet(
    value: T?,
    title: String,
    onClose: () -> Unit,
    anchor: SheetAnchor,
    content: @Composable ColumnScope.(T) -> Unit,
) {
    val held = remember { Held<T>() }
    if (value != null) held.value = value
    // Read here, not in the AnimatedVisibility lambda: a new value must reach an open sheet (gain thumb, live stats).
    val shown = value ?: held.value
    val close by rememberUpdatedState(onClose)
    if (value != null) BackHandler { close() }
    // Counted while open: no clean mode under an open sheet (SWIRL-366).
    val openSheets = LocalOpenLiveSheets.current
    if (value != null && openSheets != null) {
        DisposableEffect(openSheets) {
            openSheets.count++
            onDispose { openSheets.count-- }
        }
    }
    // Finite tweens only: Compose scales them with the system animator duration scale (0 = instant).
    AnimatedVisibility(
        visible = value != null,
        modifier = Modifier.matchParentSize(),
        enter = fadeIn(tween(ENTER_MS, easing = EmphasizedDecelerate)),
        exit = fadeOut(tween(EXIT_MS, easing = EmphasizedAccelerate)),
    ) {
        if (shown == null) return@AnimatedVisibility
        Box(
            Modifier.fillMaxSize()
                .background(SHEET_SCRIM)
                // A tap outside the sheet closes it and never reaches the camera preview's tap-to-focus.
                .pointerInput(Unit) { detectTapGestures { close() } }
                .padding(LIVE_EDGE),
        ) {
            val shape = RoundedCornerShape(Radius.xl)
            Column(
                Modifier.align(anchor.alignment)
                    .animateEnterExit(
                        enter = scaleIn(tween(ENTER_MS, easing = EmphasizedDecelerate), initialScale = 0.92f, transformOrigin = anchor.origin),
                        exit = scaleOut(tween(EXIT_MS, easing = EmphasizedAccelerate), targetScale = 0.92f, transformOrigin = anchor.origin),
                    )
                    .widthIn(max = SHEET_WIDTH)
                    .fillMaxWidth()
                    .shadow(8.dp, shape)
                    // Card (#171717): solid, so text keeps its contrast over any picture.
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh, shape)
                    .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
                    // Taps inside the sheet stay in it.
                    .pointerInput(Unit) { detectTapGestures { } }
                    .semantics { paneTitle = title }
                    .padding(start = 20.dp, end = 8.dp, bottom = 16.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(title, color = SwTheme.colors.onScrim, style = liveText(17, 700), modifier = Modifier.weight(1f).semantics { heading() })
                    IconButton(onClick = { close() }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Filled.Close, "Close", tint = SwTheme.colors.onScrim)
                    }
                }
                // Landscape is about 384 dp high: the header stays, the body scrolls.
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(end = 12.dp)) { content(shown) }
            }
        }
    }
}

