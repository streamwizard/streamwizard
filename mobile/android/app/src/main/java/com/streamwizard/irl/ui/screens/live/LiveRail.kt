package com.streamwizard.irl.ui.screens.live

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.streamwizard.irl.R
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.theme.OverlayButton
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The picture-in-picture button (SWIRL-347): [on] checked; [swaps] the small camera runs, so the
 * switch button swaps the two pictures; [reason] greys it out and says why.
 */
internal data class PipButton(val on: Boolean, val swaps: Boolean, val reason: String?, val onClick: () -> Unit)

/** How long Stop must be held. */
const val HOLD_TO_STOP_MS = 1_000

/** The rail's width; the live screen keeps the mic meter clear of it. */
internal val RAIL_WIDTH = 64.dp

/** Test tag of the "more buttons below" hint. */
internal const val RAIL_MORE_TAG = "rail-more"

/**
 * Right edge: settings (SWIRL-366), mic mute, camera switch and torch (SWIRL-111, on a camera with
 * a flash) from the top; at the bottom Go live (a tap, SWIRL-318) before live and Stop (hold)
 * while live. Privacy screen and Starting soon (SWIRL-379, [CoverButtons]) put a card in the stream
 * instead of the camera; the server side of the privacy button (SWIRL-51) is not built yet.
 */
@Composable
internal fun ControlRail(
    onSettings: () -> Unit,
    micMuted: Boolean,
    micGranted: Boolean,
    onToggleMute: () -> Unit,
    canFlip: Boolean,
    onFlip: () -> Unit,
    torchSupported: Boolean,
    torchOn: Boolean,
    onToggleTorch: () -> Unit,
    live: Boolean,
    canGoLive: Boolean,
    onGoLive: () -> Unit,
    onStop: () -> Unit,
    onStopTapped: () -> Unit,
    modifier: Modifier = Modifier,
    /** Snapshot to the gallery (SWIRL-122); null: no button. */
    onSnapshot: (() -> Unit)? = null,
    /** Picture-in-picture (SWIRL-347); null: no button. While it is on, the switch button swaps the two pictures. */
    pip: PipButton? = null,
    /** The mic button without the permission: asks for it again (SWIRL-371). */
    onFixMic: () -> Unit = {},
    /** Why Go live is off (said on a tap and by TalkBack, SWIRL-371); [onGoLiveBlocked]: the tap. */
    goLiveBlockedReason: String? = null,
    onGoLiveBlocked: () -> Unit = {},
    /** What is missing but does not block Go live (SWIRL-378): TalkBack reads it with the button. */
    goLiveWarning: String? = null,
    /** The chat's size (SWIRL-371); null: no chat, no button. A tap calls [onChat]. */
    chat: ChatSize? = null,
    onChat: () -> Unit = {},
    /** The cover on (SWIRL-379); [onCover]: a tap on a cover button, null: no cover buttons. */
    cover: StreamCover = StreamCover.None,
    onCover: ((StreamCover) -> Unit)? = null,
    /** Touch lock by hand (SWIRL-376), before and during live; null: no button. */
    onLock: (() -> Unit)? = null,
    /** Dark screen (SWIRL-376), while streaming; null: no button. */
    onDark: (() -> Unit)? = null,
    /** Says why a greyed button is off (PiP, SWIRL-378): the rail hint. */
    onSayWhy: (String) -> Unit = {},
    /** The layout canvas (SWIRL-65), before live only; null: no button. */
    onEditLayout: (() -> Unit)? = null,
) {
    Column(
        modifier = modifier.width(RAIL_WIDTH).fillMaxHeight().background(SwTheme.colors.scrim, CircleShape).padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Go live / Stop below always keeps its size: these give way first (closer together, then scrolling).
        val scroll = rememberScrollState()
        Box(Modifier.weight(1f)) {
            Column(
                modifier = Modifier.verticalScroll(scroll),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = RailGaps,
            ) {
                OverlayButton(ImageVector.vectorResource(R.drawable.ic_live_tune), "Settings", checked = false, onClick = onSettings)
                // Next to Settings: both set up the stream before it starts.
                onEditLayout?.let { OverlayButton(ImageVector.vectorResource(R.drawable.ic_live_layout), "Edit overlay layout", checked = false, onClick = it) }
                RailButtons(micMuted, micGranted, if (micGranted) onToggleMute else onFixMic, canFlip, onFlip, torchSupported, torchOn, onToggleTorch, onSnapshot, pip, onSayWhy)
                onCover?.let { CoverButtons(cover, it) }
                chat?.let { ChatButton(it, onChat) }
                onLock?.let { OverlayButton(Icons.Filled.Lock, "Lock screen", checked = false, onClick = it) }
                onDark?.let { OverlayButton(ImageVector.vectorResource(R.drawable.ic_live_dark), "Dark screen", checked = false, onClick = it) }
            }
            // More buttons below (small phones, SWIRL-366); TalkBack scrolls on its own, so no node for it.
            if (scroll.canScrollForward) {
                Box(
                    Modifier.align(Alignment.BottomCenter).testTag(RAIL_MORE_TAG).fillMaxWidth().height(32.dp)
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black))),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Icon(Icons.Filled.KeyboardArrowDown, null, tint = SwTheme.colors.onScrim, modifier = Modifier.size(20.dp))
                }
            }
        }
        if (live) HoldToStopButton(onStop, onStopTapped) else GoLiveButton(canGoLive, goLiveBlockedReason, goLiveWarning, onGoLive, onGoLiveBlocked)
    }
}

/** From the top, up to 8 dp apart; on a short rail closer, so every button stays on it. */
private val RailGaps = object : Arrangement.Vertical {
    override fun Density.arrange(totalSize: Int, sizes: IntArray, outPositions: IntArray) {
        val gap = if (sizes.size < 2) 0 else ((totalSize - sizes.sum()) / (sizes.size - 1)).coerceIn(0, 8.dp.roundToPx())
        var y = 0
        sizes.forEachIndexed { i, size ->
            outPositions[i] = y
            y += size + gap
        }
    }
}

@Composable
private fun RailButtons(
    micMuted: Boolean,
    micGranted: Boolean,
    onToggleMute: () -> Unit,
    canFlip: Boolean,
    onFlip: () -> Unit,
    torchSupported: Boolean,
    torchOn: Boolean,
    onToggleTorch: () -> Unit,
    onSnapshot: (() -> Unit)?,
    pip: PipButton?,
    onSayWhy: (String) -> Unit,
) {
    OverlayButton(
        icon = ImageVector.vectorResource(if (micMuted || !micGranted) R.drawable.ic_live_mic_off else R.drawable.ic_live_mic),
        contentDescription = when {
            !micGranted -> "No mic: tap to fix"
            micMuted -> "Microphone muted, tap to unmute"
            else -> "Mute microphone"
        },
        checked = micMuted,
        // Without the permission the caller passes the fix (SWIRL-371).
        onClick = onToggleMute,
    )
    if (canFlip) {
        val label = if (pip?.swaps == true) "Swap the two cameras" else "Switch camera"
        OverlayButton(ImageVector.vectorResource(R.drawable.ic_live_switch_camera), label, checked = false, onClick = onFlip)
    }
    pip?.let {
        // Greyed out, a tap says why (SWIRL-378): TalkBack hears "Picture-in-picture, <reason>".
        SayWhyBox(it.reason, "Picture-in-picture", say = onSayWhy) {
            OverlayButton(
                ImageVector.vectorResource(R.drawable.ic_live_pip),
                contentDescription = if (it.on) "Picture-in-picture on, tap to turn off" else "Turn picture-in-picture on",
                checked = it.on,
                onClick = it.onClick,
                enabled = it.reason == null,
            )
        }
    }
    // The camera runs before live too (SWIRL-318), so the torch works then as well.
    if (torchSupported) {
        OverlayButton(
            icon = ImageVector.vectorResource(if (torchOn) R.drawable.ic_live_torch_on else R.drawable.ic_live_torch_off),
            contentDescription = if (torchOn) "Torch on, tap to turn off" else "Turn torch on",
            checked = torchOn,
            onClick = onToggleTorch,
        )
    }
    onSnapshot?.let { OverlayButton(ImageVector.vectorResource(R.drawable.ic_live_snapshot), "Save a snapshot to the gallery", checked = false, onClick = it) }
}

/**
 * Round Go live in Stop's place: a tap; solid grey with white text while going live is not possible
 * (readable in sunlight, SWIRL-366). Then still tappable: a tap calls [onBlocked] to say why
 * ([blockedReason], also TalkBack's description, SWIRL-371). On with a [warning] (no internet, no
 * mic), TalkBack hears it before the first tap (SWIRL-378).
 */
@Composable
private fun GoLiveButton(enabled: Boolean, blockedReason: String?, warning: String?, onGoLive: () -> Unit, onBlocked: () -> Unit) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier.size(56.dp).clip(CircleShape).background(if (enabled) SwTheme.colors.statusBad else GoLiveOff)
            .then(
                when {
                    !enabled -> Modifier.semantics { contentDescription = "Go live not possible: ${blockedReason ?: "not ready yet"}" }
                    warning != null -> Modifier.semantics { contentDescription = "Go live. $warning" }
                    else -> Modifier
                },
            )
            .clickable(role = Role.Button, onClickLabel = if (enabled) "Go live" else "Say why", onClick = if (enabled) onGoLive else onBlocked),
    ) {
        Text("GO\nLIVE", color = if (enabled) OnLight else SwTheme.colors.onScrim, style = liveText(11, 800), textAlign = TextAlign.Center)
    }
}

/** Chat size (SWIRL-371): small, large, hidden, small again. */
@Composable
private fun ChatButton(size: ChatSize, onClick: () -> Unit) {
    // A plain button, not a toggle: TalkBack would read an on/off state that a 3-way cycle does not have.
    IconButton(onClick = onClick, modifier = Modifier.size(56.dp)) {
        Icon(
            ImageVector.vectorResource(R.drawable.ic_live_chat),
            contentDescription = when (size) {
                ChatSize.SMALL -> "Chat small, tap for large"
                ChatSize.LARGE -> "Chat large, tap to hide"
                ChatSize.HIDDEN -> "Chat hidden, tap to show"
            },
            tint = SwTheme.colors.onScrim,
            modifier = Modifier.size(24.dp),
        )
    }
}

private val GoLiveOff = Color(0xFF5A5A5A)

/** A short white flash over the preview each time [flashes] goes up: the snapshot button's instant feedback (SWIRL-371). */
@Composable
internal fun BoxScope.SnapshotFlash(flashes: Int) {
    val alpha = remember { Animatable(0f) }
    LaunchedEffect(flashes) {
        if (flashes == 0) return@LaunchedEffect
        alpha.snapTo(0.7f)
        alpha.animateTo(0f, tween(150))
    }
    if (alpha.value > 0f) Box(Modifier.matchParentSize().graphicsLayer { this.alpha = alpha.value }.background(Color.White))
}

/** Round red Stop: press and hold [HOLD_TO_STOP_MS] (the ring fills); a short tap only calls [onTapped]. */
@Composable
private fun HoldToStopButton(onStop: () -> Unit, onTapped: () -> Unit) {
    val stop by rememberUpdatedState(onStop)
    val tapped by rememberUpdatedState(onTapped)
    val progress = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier.size(56.dp).clip(CircleShape).background(SwTheme.colors.statusBad)
            // Screen readers: "double tap and hold" is the long click.
            .semantics {
                role = Role.Button
                contentDescription = "Stop stream, hold to stop"
                onLongClick("Stop stream") { stop(); true }
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown()
                    // In real time: with animations off in the phone's settings a tap would end the hold at once.
                    val hold = scope.launch(RealTime) {
                        progress.animateTo(1f, tween(HOLD_TO_STOP_MS, easing = LinearEasing))
                        stop()
                    }
                    waitForUpOrCancellation()
                    if (hold.isActive) tapped()
                    hold.cancel()
                    scope.launch { progress.snapTo(0f) }
                }
            },
    ) {
        CircularProgressIndicator(
            progress = { progress.value },
            modifier = Modifier.fillMaxSize(),
            color = OnLight,
            trackColor = Color.Transparent,
            strokeWidth = 3.dp,
        )
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(ImageVector.vectorResource(R.drawable.ic_live_stop), null, tint = OnLight, modifier = Modifier.size(20.dp))
            Text("HOLD", color = OnLight, style = liveText(10, 800))
        }
    }
}

/**
 * Battery and heat for the phone plate; [thermalStatus] is the phone's own `PowerManager.THERMAL_STATUS_*`,
 * [powerHeat] the power guard's ([StreamState.powerHeat]: CRITICAL with forecast and cool-down
 * hold included, else NONE).
 */
data class PhoneHealth(
    val batteryPercent: Int?,
    val celsius: Double?,
    val thermalStatus: Int = PowerManager.THERMAL_STATUS_NONE,
    val powerHeat: Int = PowerManager.THERMAL_STATUS_NONE,
) {
    /**
     * The chip's heat for [heatWord] and [heatStatus]: the worse of the guard's heat and the phone's
     * own status from CRITICAL on, so its word never trails the heat banner's (SWIRL-350).
     */
    val heat: Int get() =
        maxOf(powerHeat, if (thermalStatus >= PowerManager.THERMAL_STATUS_CRITICAL) thermalStatus else PowerManager.THERMAL_STATUS_NONE)
}

fun PhoneHealth.withPowerHeat(powerHeat: Int): PhoneHealth = copy(powerHeat = powerHeat)

/**
 * Polls the sticky battery broadcast and the thermal status every second while the screen is
 * started (SWIRL-119), never in the background. A poll, not listeners: the battery broadcast comes
 * only on a change, and the thermal status read in the same tick is at most a second late.
 */
@Composable
internal fun rememberPhoneHealth(): PhoneHealth? {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var health by remember { mutableStateOf<PhoneHealth?>(null) }
    LaunchedEffect(context, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                health = readPhoneHealth(context)
                delay(1_000)
            }
        }
    }
    return health
}

private fun readPhoneHealth(context: Context): PhoneHealth {
    val battery = ContextCompat.registerReceiver(
        context, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    val tenths = battery?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE) ?: Int.MIN_VALUE
    val celsius = tenths.takeIf { it != Int.MIN_VALUE }?.let { it / 10.0 }
    val thermal = if (Build.VERSION.SDK_INT >= 29) {
        context.getSystemService(PowerManager::class.java)?.currentThermalStatus ?: PowerManager.THERMAL_STATUS_NONE
    } else {
        PowerManager.THERMAL_STATUS_NONE
    }
    return PhoneHealth(
        batteryPercent = if (level >= 0 && scale > 0) level * 100 / scale else null,
        celsius = celsius,
        thermalStatus = thermal,
    )
}
