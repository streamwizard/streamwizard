package com.streamwizard.irl.ui.screens.live

import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.streamwizard.irl.ui.screens.findActivity
import com.streamwizard.irl.ui.theme.LiveIndicator

internal const val DARK_SCREEN_TEXT = "Screen off to save battery. Still live."
internal const val DARK_SCREEN_WAKE = "Turn screen back on"

/** The dark screen is on (provided by the live view): the preview leaves out its camera surface. */
internal val LocalLiveDark = compositionLocalOf { false }

/** Window brightness while dark (0..1). */
private const val DARK_BRIGHTNESS = 0.01f

private val DarkText = Color(0xFF8A8A8A)

/**
 * Dark screen (SWIRL-376): pure black over the whole live view, above the touch lock, with the
 * window at minimum brightness. The preview leaves out its camera surface meanwhile ([LocalLiveDark]),
 * so the picture stops drawing; the stream and the phone overlays run on. LIVE, the time and [banner] (trouble breaks through) stay. Every
 * touch is taken, and the last finger up calls [onWake]: the waking tap reaches nothing below.
 * Back and TalkBack's click wake too.
 */
@Composable
internal fun BoxScope.LiveDarkScreen(durationUs: Long, onWake: () -> Unit, banner: @Composable BoxScope.() -> Unit) {
    val wake by rememberUpdatedState(onWake)
    MinimumBrightness()
    PauseVolumeKeyZoom()
    BackHandler { wake() }
    Box(
        // Above the columns clean mode lifts (zIndex 1).
        Modifier.matchParentSize().zIndex(2f).background(Color.Black)
            .clearAndSetSemantics {
                contentDescription = DARK_SCREEN_TEXT
                // TalkBack says it when the screen goes dark.
                liveRegion = LiveRegionMode.Polite
                onClick(label = DARK_SCREEN_WAKE) { wake(); true }
            }
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val changes = awaitPointerEvent().changes
                        changes.forEach { it.consume() }
                        if (changes.none { it.pressed } && changes.any { it.previousPressed }) wake()
                    }
                }
            },
    ) {
        Column(Modifier.align(Alignment.Center).alpha(0.7f), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                LiveIndicator()
                Text(liveDurationText(durationUs), color = DarkText, style = liveText(20, 700))
            }
            Text(DARK_SCREEN_TEXT, color = DarkText, style = liveText(13, 600))
        }
    }
    // No touch handling of its own: a tap on it falls through to the black layer and wakes.
    Box(Modifier.matchParentSize().zIndex(2f), content = banner)
}

/** Window brightness to [DARK_BRIGHTNESS] while shown, back to the system's on dispose. */
@Composable
private fun MinimumBrightness() {
    val context = LocalContext.current
    DisposableEffect(context) {
        val window = context.findActivity()?.window
        window?.let { it.attributes = it.attributes.apply { screenBrightness = DARK_BRIGHTNESS } }
        onDispose { window?.let { it.attributes = it.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE } } }
    }
}
