package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.audio.MicProcessingSettings
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlaySoundMode
import com.streamwizard.irl.overlay.overlayLocalPlays
import com.streamwizard.irl.overlay.withMuted
import com.streamwizard.irl.overlay.withSoundMode
import com.streamwizard.irl.overlay.withStreamVolume
import com.streamwizard.irl.overlay.withVolume
import com.streamwizard.irl.ui.theme.Status
import com.streamwizard.irl.ui.theme.StatusPill
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The audio sheet's overlay sound (SWIRL-359, SWIRL-363, SWIRL-369): a card per overlay shown on
 * the phone (also the one sent with the stream) with a mute, where its sound goes, its phone
 * volume and its stream volume, saved through [onChange] (`OverlayPrefs.update`).
 */
@Composable
internal fun LiveOverlayMixer(overlays: List<Overlay>, earbuds: Boolean, onChange: ((List<Overlay>) -> List<Overlay>) -> Unit) {
    val shown = overlays.filter { it.showOnPhone }
    if (shown.isEmpty()) return
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Overlay sound", color = SwTheme.colors.onScrim, style = liveText(14, 700), modifier = Modifier.semantics { heading() })
        for (overlay in shown) key(overlay.id) {
            MixerCard(
                overlay,
                earbuds,
                onVolume = { v -> onChange { it.withVolume(overlay.id, v) } },
                onStreamVolume = { v -> onChange { it.withStreamVolume(overlay.id, v) } },
                onMode = { m -> onChange { it.withSoundMode(overlay.id, m) } },
                onMuted = { m -> onChange { it.withMuted(overlay.id, m) } },
            )
        }
    }
}

internal fun soundModeLabel(mode: OverlaySoundMode) = when (mode) {
    OverlaySoundMode.MIC_ONLY -> "Only me"
    OverlaySoundMode.STREAM_ONLY -> "Only viewers"
    OverlaySoundMode.BOTH -> "Both"
}

/** A card's sliders: Stream is hidden when only the phone plays, Phone when only viewers hear it. */
internal data class MixerSliders(val phoneShown: Boolean, val streamShown: Boolean)

internal fun mixerSliders(mode: OverlaySoundMode) = MixerSliders(
    phoneShown = mode != OverlaySoundMode.STREAM_ONLY,
    streamShown = mode != OverlaySoundMode.MIC_ONLY,
)

/** A slider value to whole 5 % (the slider's steps). */
internal fun snapVolume(value: Float): Float = (value * 20).roundToInt() / 20f

@Composable
private fun MixerCard(
    overlay: Overlay,
    earbuds: Boolean,
    onVolume: (Float) -> Unit,
    onStreamVolume: (Float) -> Unit,
    onMode: (OverlaySoundMode) -> Unit,
    onMuted: (Boolean) -> Unit,
) {
    val onScrim = SwTheme.colors.onScrim
    val sliders = mixerSliders(overlay.soundMode)
    Column(
        Modifier.fillMaxWidth().background(onScrim.copy(alpha = 0.08f), RoundedCornerShape(12.dp)).padding(start = 4.dp, end = 12.dp, bottom = 8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { onMuted(!overlay.muted) }, modifier = Modifier.size(48.dp)) {
                Icon(
                    ImageVector.vectorResource(if (overlay.muted) R.drawable.ic_live_volume_off else R.drawable.ic_live_volume),
                    if (overlay.muted) "Unmute ${overlay.name}" else "Mute ${overlay.name}",
                    tint = if (overlay.muted) SwTheme.colors.mutedForeground else onScrim,
                    modifier = Modifier.size(20.dp),
                )
            }
            Text(overlay.name, color = onScrim, style = liveText(14, 500), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            SoundModePicker(overlay.name, overlay.soundMode, onMode)
        }
        Column(Modifier.padding(start = 8.dp)) {
            // The SWIRL-66 override for this phone's overlays: the camera mic hears the speaker.
            if (!earbuds && overlayLocalPlays(overlay)) StatusPill(Status.Warn, SPEAKER_WARNING)
            if (sliders.phoneShown) VolumeSlider("Phone", overlay.volume, "${overlay.name} phone volume", onVolume)
            if (sliders.streamShown) VolumeSlider("Stream", overlay.streamVolume, "${overlay.name} stream volume", onStreamVolume)
        }
    }
}

/** Where [name]'s sound goes, as a dropdown (the [MicChoicePicker][com.streamwizard.irl.ui.screens.MicChoicePicker] pattern). */
@OptIn(ExperimentalMaterial3Api::class) // ExposedDropdownMenuBox
@Composable
private fun SoundModePicker(name: String, mode: OverlaySoundMode, onMode: (OverlaySoundMode) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { expanded = it }, modifier = Modifier.width(168.dp)) {
        OutlinedTextField(
            value = soundModeLabel(mode),
            onValueChange = {},
            readOnly = true,
            singleLine = true,
            textStyle = liveText(14, 500).copy(color = SwTheme.colors.onScrim),
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            // TalkBack names the overlay: every card has the same dropdown.
            modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable).fillMaxWidth()
                .semantics { contentDescription = "$name sound: ${soundModeLabel(mode)}" },
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (option in OverlaySoundMode.entries) {
                DropdownMenuItem(
                    text = { Text(soundModeLabel(option)) },
                    onClick = {
                        expanded = false
                        onMode(option)
                    },
                    contentPadding = ExposedDropdownMenuDefaults.ItemContentPadding,
                )
            }
        }
    }
}

/** Shown when the overlay plays on the speaker (no earbuds): the camera mic hears it. */
internal const val SPEAKER_WARNING = "Plays on the speaker: the mic hears it"

@Composable
private fun VolumeSlider(label: String, value: Float, description: String, onChange: (Float) -> Unit) {
    val color = SwTheme.colors.onScrim
    val current by rememberUpdatedState(value)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(label, color = color, style = liveText(12, 500), modifier = Modifier.weight(1f))
            // An older saved level (e.g. 37 %) shows as is until the slider moves.
            Text("${(value * 100).roundToInt()}%", color = color, style = liveText(14, 700))
        }
        Slider(
            value = value,
            onValueChange = { onChange(snapVolume(it)) },
            steps = 19,
            modifier = Modifier.fillMaxWidth().thumbOnlyDrag(LocalLayoutDirection.current == LayoutDirection.Rtl) { current }
                .semantics { contentDescription = description },
        )
    }
}

/** Half the Material 3 slider thumb's width (4 dp handle in 1.3): its centre runs from this inset to the width minus it. */
private val THUMB_HALF = 2.dp

/** How far from the thumb's centre a touch may start and still move it. */
private val THUMB_REACH = 24.dp

/**
 * On a [Slider]: only a drag that starts within [THUMB_REACH] of the thumb at [fraction] (0..1 of
 * the range) moves it, and a tap never jumps it. Elsewhere a sideways drag is consumed before the
 * slider sees it; an up-and-down drag is left alone so the sheet still scrolls. TalkBack and keys
 * do not go through here.
 */
internal fun Modifier.thumbOnlyDrag(rtl: Boolean, fraction: () -> Float) = pointerInput(rtl) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val half = THUMB_HALF.toPx()
        val f = fraction().coerceIn(0f, 1f).let { if (rtl) 1f - it else it }
        val near = abs(down.position.x - (half + f * (size.width - 2 * half))) <= THUMB_REACH.toPx()
        // Near the thumb the slider needs the down: its press sets where a drag starts from.
        if (!near) down.consume()
        // Half the slop, so this decides before the slider (full slop) or the sheet's scroll does.
        val slop = viewConfiguration.touchSlop / 2
        var moving = false // near: a drag began; away: a sideways drag
        while (true) {
            val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
            val moved = change.position - down.position
            if (near) {
                moving = moving || moved.getDistance() > viewConfiguration.touchSlop
                // An unmoved up is eaten, so the slider's tap-to-jump does not fire.
                if (!change.pressed && !moving) change.consume()
            } else {
                if (!moving) {
                    if (abs(moved.y) > slop && abs(moved.y) >= abs(moved.x)) break // a scroll: not ours
                    moving = abs(moved.x) > slop
                }
                if (moving) change.consume()
            }
            if (!change.pressed) break
        }
    }
}

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun OverlayMixerPreview() = StreamWizardTheme {
    val overlays = listOf(
        Overlay("1", OverlayKind.STREAMWIZARD, "Main scene", "https://overlay.streamwizard.org/x", 1920, 1080, showOnPhone = true, volume = 0.6f),
        Overlay(
            "2", OverlayKind.CUSTOM, "Sound alerts with a very long name that does not fit", "https://alerts.example.com/w", 1280, 720,
            showOnPhone = true, muted = true, soundMode = OverlaySoundMode.MIC_ONLY,
        ),
        Overlay("3", OverlayKind.CUSTOM, "Chat", "https://chat.example.com/w", 1280, 720, showOnPhone = true, volume = 0.35f, soundMode = OverlaySoundMode.BOTH),
    )
    // A grey stand-in for the camera picture.
    Box(Modifier.fillMaxSize().background(Color(0xFF8A9AA6))) {
        LiveSheet(MicProcessingSettings(gainDb = 3f, noiseReduction = true), "Audio settings", onClose = {}, SheetAnchor.BottomCenter) {
            AudioPanel(it, level = { null }, onGainDb = {}, onNoiseReduction = {}, live = false)
            LiveOverlayMixer(overlays, earbuds = false, onChange = {})
        }
    }
}
