package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.tooling.preview.Preview
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.audio.MicGain
import com.streamwizard.irl.media.audio.MicProcessingSettings
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.ui.screens.MicChoicePicker
import com.streamwizard.irl.ui.theme.ScrimPlate
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.roundToInt

/** What the live view needs from the controller for the mic (SWIRL-116). */
class LiveAudioActions(
    /** The level since the previous call; null without running audio. */
    val level: () -> AudioLevel?,
    val setGainDb: (Float) -> Unit,
    /** Our RNNoise filter (SWIRL-301), the same saved setting as Settings > Audio. */
    val setNoiseReduction: (Boolean) -> Unit,
    /** A new mic choice was saved: the pre-live camera and mic restart with it (SWIRL-318). */
    val micChoiceChanged: () -> Unit = {},
)

/** Gap from the screen's bottom edge to the mic meter plate. */
internal val MIC_PLATE_BOTTOM = 16.dp

/** The mic meter plate is at least this tall (icon 18 dp plus its 10 dp padding). At 2x font scale it grows to about 50 dp; the gaps above it in [EV_ROW_BOTTOM_ON_LIVE] absorb that. */
internal val MIC_PLATE_MIN_HEIGHT = 40.dp

/** Gap from the bottom edge to the rail hint ("Hold to stop"): above the mic meter's row. */
internal val RAIL_HINT_BOTTOM = MIC_PLATE_BOTTOM + MIC_PLATE_MIN_HEIGHT + 8.dp

/**
 * Gap from the bottom edge to the EV row on the live view (SWIRL-109): it sits above the meter
 * plate and the rail hint (about 40 dp, 48 at large text), so none overlap and all stay reachable.
 */
internal val EV_ROW_BOTTOM_ON_LIVE = RAIL_HINT_BOTTOM + 48.dp + 8.dp

/**
 * Gap from the screen's end edge to the EV row on the live view (`evRowEndInset` turns it into the
 * preview's): next to the rail, clear of the chat in the bottom start corner (SWIRL-371).
 */
internal val EV_ROW_END_ON_LIVE = RAIL_WIDTH + LIVE_EDGE + 8.dp

/** The meter's bottom: quieter reads as empty. */
internal const val METER_FLOOR_DBFS = -60.0

/** A peak at or above this marks clipping (16-bit full scale is 0 dBFS). */
internal const val CLIP_DBFS = -0.5

/** How long the clipping mark stays lit after the last clipped peak. */
private const val CLIP_HOLD_MS = 1_000L

/** About 15 updates a second. */
private const val METER_POLL_MS = 66L

/** [dbfs] as a 0..1 bar length from [METER_FLOOR_DBFS] to 0 dBFS. */
internal fun meterFraction(dbfs: Double): Float = ((dbfs - METER_FLOOR_DBFS) / -METER_FLOOR_DBFS).coerceIn(0.0, 1.0).toFloat()

/** "+3 dB", "0 dB", "-6 dB". */
internal fun gainLabel(db: Float): String {
    val r = db.roundToInt()
    return String.format(Locale.US, if (r > 0) "+%d dB" else "%d dB", r)
}

/**
 * While streaming and before live (SWIRL-318): the mic meter bottom centre, and the audio panel it
 * opens, with the overlay sound mixer below the mic (SWIRL-359).
 */
@Composable
internal fun BoxScope.LiveAudioOverlay(
    stream: StreamState,
    audio: LiveAudioActions,
    overlays: List<Overlay> = emptyList(),
    earbuds: Boolean = false,
    onOverlaysChange: ((List<Overlay>) -> List<Overlay>) -> Unit = {},
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val shown = stream.phase == StreamPhase.STREAMING || stream.phase == StreamPhase.IDLE || stream.phase == StreamPhase.READY
    // Closed while starting or stopping, so the stream does not start or end under the panel.
    LaunchedEffect(shown) { if (!shown) open = false }
    // One poller for the plate and the sheet: a read drains the meter, so two would split the peaks.
    val micLevel = rememberMicLevel(audio.level)
    // Over the other plates and the EV row (SWIRL-301); it plays its exit when the phase closes it.
    LiveSheet(stream.micProcessing.takeIf { open && shown }, "Audio settings", onClose = { open = false }, SheetAnchor.BottomCenter) { settings ->
        AudioPanel(settings, level = { micLevel.value }, onGainDb = audio.setGainDb, onNoiseReduction = audio.setNoiseReduction, live = stream.isLive, onMicChoice = audio.micChoiceChanged)
        LiveOverlayMixer(overlays, earbuds, onOverlaysChange)
    }
    // Hidden while the sheet is open: the sheet grows from its spot.
    if (!shown || open) return
    MicLevelPlate(
        read = { micLevel.value },
        muted = stream.micMuted,
        gainDb = stream.micProcessing.gainDb,
        onOpen = { open = true },
        modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = MIC_PLATE_BOTTOM).then(switcherMark(SwitcherMark.MIC)),
    )
}

/** Polls [read] about 15 times a second while composed and started (not with the screen off); read `.value` only where it is drawn. */
@Composable
internal fun rememberMicLevel(read: () -> AudioLevel?): State<AudioLevel?> {
    val current by rememberUpdatedState(read)
    val level = remember { mutableStateOf<AudioLevel?>(null) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                level.value = current()
                delay(METER_POLL_MS)
            }
        }
    }
    return level
}

/**
 * Bottom centre while live: the mic level (RMS bar, peak tick) with a clipping mark that holds
 * [CLIP_HOLD_MS]. Dimmed while muted (the stream then carries silence). Tap opens [AudioPanel].
 */
@Composable
internal fun MicLevelPlate(read: () -> AudioLevel?, muted: Boolean, gainDb: Float, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val level = read()
    var clips by remember { mutableLongStateOf(0L) }
    var clipping by remember { mutableStateOf(false) }
    LaunchedEffect(level) { if (level != null && level.peakDbfs >= CLIP_DBFS) clips++ }
    // Every clipped peak restarts the hold.
    LaunchedEffect(clips) {
        if (clips == 0L) return@LaunchedEffect
        clipping = true
        delay(CLIP_HOLD_MS)
        clipping = false
    }
    val description = when {
        level == null -> "Microphone level: no audio"
        clipping -> "Microphone level: clipping, tap for audio settings"
        else -> "Microphone level, tap for audio settings"
    }
    ScrimPlate(
        modifier.heightIn(min = MIC_PLATE_MIN_HEIGHT).clickable(role = Role.Button, onClick = onOpen).semantics(mergeDescendants = true) {
            contentDescription = description
        },
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                ImageVector.vectorResource(if (muted) R.drawable.ic_live_mic_off else R.drawable.ic_live_mic),
                null,
                tint = SwTheme.colors.onScrim,
                modifier = Modifier.size(18.dp),
            )
            LevelBar({ level }, Modifier.width(140.dp).height(8.dp).alpha(if (muted) 0.35f else 1f))
            Box(Modifier.size(10.dp).background(if (clipping) SwTheme.colors.statusBad else SwTheme.colors.scrim, CircleShape))
            Text(if (clipping) "CLIP" else gainLabel(gainDb), color = if (clipping) SwTheme.colors.statusBad else SwTheme.colors.onScrim, style = liveText(12, 700))
        }
    }
}

@Composable
private fun LevelBar(read: () -> AudioLevel?, modifier: Modifier) {
    val level = read() // read here, so only the bar redraws at the poll rate
    val rms = level?.let { meterFraction(it.rmsDbfs) } ?: 0f
    val peak = level?.let { meterFraction(it.peakDbfs) } ?: 0f
    val color = when {
        level == null -> SwTheme.colors.mutedForeground
        level.peakDbfs >= CLIP_DBFS -> SwTheme.colors.statusBad
        level.peakDbfs >= -6.0 -> SwTheme.colors.statusWarn
        else -> SwTheme.colors.statusGood
    }
    Box(modifier.background(SwTheme.colors.mutedForeground.copy(alpha = 0.3f), CircleShape)) {
        Box(Modifier.fillMaxWidth(rms).fillMaxHeight().background(color, CircleShape))
        if (peak > 0f) {
            Row(Modifier.fillMaxWidth(peak).fillMaxHeight()) {
                Spacer(Modifier.weight(1f))
                Box(Modifier.width(2.dp).fillMaxHeight().background(SwTheme.colors.onScrim))
            }
        }
    }
}

/** The audio sheet's body: input gain (live, saved) with the mic [level] under it, our noise reduction (RNNoise, SWIRL-301) and the mic choice (read-only while live). */
@Composable
internal fun AudioPanel(
    settings: MicProcessingSettings,
    level: () -> AudioLevel?,
    onGainDb: (Float) -> Unit,
    onNoiseReduction: (Boolean) -> Unit,
    live: Boolean,
    onMicChoice: () -> Unit = {},
) {
    val onScrim = SwTheme.colors.onScrim
    val gainFraction by rememberUpdatedState((settings.gainDb - MicGain.MIN_DB) / (MicGain.MAX_DB - MicGain.MIN_DB))
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Input gain", color = onScrim, style = liveText(14, 500), modifier = Modifier.weight(1f))
            Text(gainLabel(settings.gainDb), color = onScrim, style = liveText(14, 700))
        }
        Slider(
            value = settings.gainDb,
            onValueChange = { onGainDb(it.roundToInt().toFloat()) },
            valueRange = MicGain.MIN_DB..MicGain.MAX_DB,
            steps = (MicGain.MAX_DB - MicGain.MIN_DB).roundToInt() - 1,
            modifier = Modifier.thumbOnlyDrag(LocalLayoutDirection.current == LayoutDirection.Rtl) { gainFraction }
                .semantics { contentDescription = "Input gain ${gainLabel(settings.gainDb)}" },
        )
        LevelBar(level, Modifier.fillMaxWidth().padding(horizontal = 2.dp).height(6.dp))
        PanelSwitch("Noise reduction", "Reduces steady noise like traffic", settings.noiseReduction, onNoiseReduction)
        // While live the choice applies from the next start, so it is read-only then.
        MicChoicePicker(enabled = !live, textColor = onScrim, onChoice = onMicChoice)
    }
}

@Composable
private fun PanelSwitch(label: String, supporting: String?, checked: Boolean, onChange: (Boolean) -> Unit) {
    // The whole row toggles, so TalkBack reads the label with the switch.
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value = checked, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, color = SwTheme.colors.onScrim, style = liveText(14, 500))
            if (supporting != null) Text(supporting, color = SwTheme.colors.mutedForeground, style = liveText(12, 500))
        }
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun AudioSheetPreview() = StreamWizardTheme {
    // A grey stand-in for the camera picture.
    Box(Modifier.fillMaxSize().background(Color(0xFF8A9AA6))) {
        LiveSheet(MicProcessingSettings(gainDb = 3f, noiseReduction = true), "Audio settings", onClose = {}, SheetAnchor.BottomCenter) {
            AudioPanel(it, level = { null }, onGainDb = {}, onNoiseReduction = {}, live = false)
        }
    }
}
