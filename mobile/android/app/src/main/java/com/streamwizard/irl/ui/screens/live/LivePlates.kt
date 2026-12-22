package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.streamwizard.irl.R
import com.streamwizard.irl.net.ChannelInfo
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.ui.theme.Geist
import com.streamwizard.irl.ui.theme.LiveIndicator
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.ScrimPlate
import com.streamwizard.irl.ui.theme.Status
import com.streamwizard.irl.ui.theme.SwTheme

internal val OnLight = Color(0xFF0A0A0A)
// Light enough to read over a sunlit picture (SWIRL-366).
private val Secondary = Color(0xFFE6E6E6)

internal fun liveText(size: Int, weight: Int) =
    TextStyle(fontFamily = Geist, fontSize = size.sp, fontWeight = FontWeight(weight), fontFeatureSettings = "tnum")

/** Gap from the screen edge to the live view's corner plates. */
internal val LIVE_EDGE = 16.dp

/** The links plate's fixed width (bottom-left). */
internal val LINKS_PLATE_WIDTH = 220.dp

/** The MIC MUTED pill is at least this tall. */
internal val MIC_MUTED_PILL_HEIGHT = 32.dp

/**
 * The status plate with its bitrate and info lines is about this tall at font scale 1: 2 x 10 dp
 * padding, 24 dp LIVE row, 2 x 8 dp gap, 16 dp bitrate row, 16 dp info row. Hidden info: shorter.
 */
internal val STATUS_PLATE_MIN_HEIGHT = 92.dp

/**
 * Gap from the top edge to the "AE/AF LOCK" badge on the live view (SWIRL-308): it sits under the
 * status plate, so both stay readable. A 20 dp gap at font scale 1. Known limit: the plate's text
 * grows with the font scale, and from about 1.35x the plate reaches the badge again.
 */
internal val LOCK_BADGE_TOP_ON_LIVE = LIVE_EDGE + STATUS_PLATE_MIN_HEIGHT + 20.dp

/**
 * Top-left: LIVE (RECONNECTING in the warn colour while [reconnecting], SWIRL-119), how long,
 * and while [infoShown] the bitrate line (warn colour + arrow while lowered) and the [info] line
 * (SWIRL-295). [canHide]: an arrow shows that a tap hides or shows the lines; the live screen
 * puts the click on [modifier]. Without [canHide] (touch lock) hidden lines keep a dim arrow, so
 * the streamer knows they can come back. [lines] goes on the arrow and the lines (clean mode
 * fades them and keeps their room, SWIRL-366).
 */
@Composable
internal fun StatusPlate(
    durationUs: Long,
    bitrate: BitrateLine?,
    modifier: Modifier = Modifier,
    info: String? = null,
    infoShown: Boolean = true,
    canHide: Boolean = false,
    reconnecting: Boolean = false,
    lines: Modifier = Modifier,
) {
    ScrimPlate(modifier) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                if (reconnecting) LiveIndicator(text = "RECONNECTING", color = SwTheme.colors.statusWarn) else LiveIndicator()
                Text(liveDurationText(durationUs), color = SwTheme.colors.onScrim, style = liveText(20, 700))
                if (canHide || !infoShown) {
                    val arrow = if (infoShown) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown
                    Icon(arrow, null, tint = Secondary.copy(alpha = if (canHide) 1f else 0.4f), modifier = lines.size(20.dp))
                }
            }
            if (!infoShown) return@Column
            bitrate?.let { line ->
                val color = if (line.lowered) SwTheme.colors.statusWarn else Secondary
                Row(lines, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (line.lowered) {
                        Icon(ImageVector.vectorResource(R.drawable.ic_live_arrow_down), null, tint = color, modifier = Modifier.size(16.dp))
                    }
                    Text(line.text, color = color, style = liveText(14, if (line.lowered) 700 else 600))
                }
            }
            info?.let { Text(it, lines, color = Secondary, style = liveText(13, 600)) }
        }
    }
}

/** Top-left before live (SWIRL-318): a grey OFFLINE pill and the bitrate the stream would start at. */
@Composable
internal fun PreLiveStatusPlate(startBitrate: String, modifier: Modifier = Modifier) {
    ScrimPlate(modifier) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            LiveIndicator(text = "OFFLINE", color = SwTheme.colors.mutedForeground)
            Text(startBitrate, color = Secondary, style = liveText(14, 600))
        }
    }
}

/**
 * Bottom-left: one row per link with signal bars and a state word, so it never relies on colour
 * alone ("Weak · 1.2 Mbit/s", "Down 0:14" with an icon, "Connecting"). Under the rows, the plain
 * [linkStatusLine] when [showStatus]. Not [statusVisible]: the line keeps its room but is neither
 * drawn nor read out; the live screen does that while the trouble banner already says the same, so
 * the plate does not jump (SWIRL-366). [modifier] goes on the outer plate (the detail screen hooks a click on it).
 */
@Composable
internal fun LinksPlate(rows: List<LinkHealthRow>, modifier: Modifier = Modifier, showStatus: Boolean = true, statusVisible: Boolean = true) {
    if (rows.isEmpty()) return
    ScrimPlate(modifier.width(LINKS_PLATE_WIDTH)) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            LocalLiveDebug.current?.linksPlateLine?.invoke()
            rows.forEach { LinkHealthRowView(it) }
            if (showStatus) {
                linkStatusLine(rows)?.let {
                    val hidden = if (statusVisible) Modifier else Modifier.alpha(0f).clearAndSetSemantics {}
                    Text(it, hidden, color = SwTheme.colors.statusWarn, style = liveText(12, 600), maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun LinkHealthRowView(r: LinkHealthRow) {
    // Pre-live "No network" is no alarm: neutral like Connecting; the word and 0 bars say it.
    val neutral = r.downText == CONNECTING || (r.word != null && r.state == LinkHealthState.DOWN)
    val color = when {
        neutral -> Secondary
        r.state == LinkHealthState.UP -> SwTheme.colors.statusGood
        r.state == LinkHealthState.WEAK -> SwTheme.colors.statusWarn
        else -> SwTheme.colors.statusBad
    }
    val text = r.word ?: when (r.state) {
        LinkHealthState.UP -> if (!r.primary && r.sharePct == 0.0) "Idle" else mbpsText(r.kbps)
        LinkHealthState.WEAK -> "Weak · " + mbpsText(r.kbps)
        LinkHealthState.DOWN -> r.downText ?: downText(null)
    }
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        // One TalkBack node, including the bar count the eye reads (none pre-live: not a measured signal).
        modifier = Modifier.clearAndSetSemantics { contentDescription = (if (r.word != null) "${r.label}, $text" else "${r.label}, $text, ${r.bars} of 3 bars") + (r.radio?.let { ", $it" } ?: "") },
    ) {
        SignalBars(r.bars, color)
        Column(Modifier.weight(1f)) {
            Text(r.label, color = SwTheme.colors.onScrim, style = liveText(13, 600), maxLines = 1, overflow = TextOverflow.Ellipsis)
            // The carrier line (SWIRL-43), small under the label.
            r.radio?.let { Text(it, color = Secondary, style = liveText(11, 500), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (r.state == LinkHealthState.DOWN && !neutral) {
            Icon(Icons.Filled.Close, null, tint = color, modifier = Modifier.size(14.dp))
        }
        val ok = r.state == LinkHealthState.UP || neutral
        Text(text, color = if (ok) Secondary else color, style = liveText(13, if (ok) 500 else 700))
    }
}

/** Three rising bars, [filled] of them lit; the rest show as a dim track. */
@Composable
private fun SignalBars(filled: Int, color: Color) {
    val track = SwTheme.colors.onScrim.copy(alpha = 0.18f)
    Row(horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.Bottom, modifier = Modifier.height(12.dp)) {
        for (i in 1..3) {
            Box(Modifier.width(3.dp).height((4 * i).dp).background(if (i <= filled) color else track, RoundedCornerShape(1.dp)))
        }
    }
}

/**
 * Top-right: battery and temperature with the [heatWord] (coloured by [heatStatus]); stays in clean mode (SWIRL-376).
 * Then the account's Cloud OBS (SWIRL-414), none when it has no instance or the state is unknown;
 * while it is off the whole plate is the Start button (SWIRL-415: a 48 dp target without a bigger
 * plate; [onStartCloudObs] null: not tappable).
 */
@Composable
internal fun PhonePlate(
    health: PhoneHealth?,
    fahrenheit: Boolean,
    modifier: Modifier = Modifier,
    cloudObs: CloudObsView = CloudObsView(),
    onStartCloudObs: (() -> Unit)? = null,
    /** While OBS runs the plate opens the scene list (SWIRL-419); null: not tappable. */
    onOpenScenes: (() -> Unit)? = null,
) {
    val status = health?.let { heatStatus(it.heat) }
    val tap = when {
        onStartCloudObs != null && cloudObs.canStart ->
            Modifier.clip(RoundedCornerShape(Radius.lg)).clickable(onClickLabel = "Start Cloud OBS", role = Role.Button, onClick = onStartCloudObs)
        onOpenScenes != null && cloudObs.state == CloudObsState.RUNNING ->
            Modifier.clip(RoundedCornerShape(Radius.lg)).clickable(onClickLabel = "Cloud OBS scenes", role = Role.Button, onClick = onOpenScenes)
        else -> null
    }
    ScrimPlate(tap?.let { modifier.then(it) } ?: modifier) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            cloudObsText(cloudObs.state)?.let {
                val text = when {
                    cloudObs.busy -> "OBS starting"
                    tap != null && cloudObs.canStart -> "$it · Start"
                    tap != null -> "$it · Scenes"
                    else -> it
                }
                Chip(R.drawable.ic_live_cloud, text, status = if (cloudObs.state == CloudObsState.OFF) Status.Warn else null)
            }
            health?.batteryPercent?.let { Chip(R.drawable.ic_live_battery, "$it %", status = null) }
            val heat = health?.let { heatWord(it.heat) }
            val temp = health?.celsius?.let { temperatureText(it, heat, fahrenheit) } ?: heat?.replaceFirstChar { it.uppercase() }
            temp?.let { Chip(R.drawable.ic_live_thermostat, it, status = status) }
        }
    }
}

/** The Cloud OBS chip's words; null shows no chip. */
internal fun cloudObsText(state: CloudObsState?): String? = when (state) {
    CloudObsState.RUNNING -> "OBS on"
    CloudObsState.STARTING -> "OBS starting"
    CloudObsState.OFF -> "OBS off"
    CloudObsState.NONE, null -> null
}

/** Under the status plate while the mic is muted (SWIRL-366): high contrast, so a muted stream is never missed. */
@Composable
internal fun MicMutedPill(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.heightIn(min = MIC_MUTED_PILL_HEIGHT)
            .background(SwTheme.colors.statusBad, RoundedCornerShape(Radius.lg))
            .clearAndSetSemantics { contentDescription = "Microphone muted" }
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(ImageVector.vectorResource(R.drawable.ic_live_mic_off), null, tint = Color.White, modifier = Modifier.size(16.dp))
        Text("MIC MUTED", color = Color.White, style = liveText(13, 800), maxLines = 1)
    }
}

@Composable
private fun Chip(icon: Int, text: String, status: Status?) {
    val hot = status != null
    val fg = if (hot) OnLight else SwTheme.colors.onScrim
    val bg = when (status) {
        Status.Bad -> SwTheme.colors.statusBad
        Status.Warn -> SwTheme.colors.statusWarn
        else -> Color.Transparent
    }
    Row(
        modifier = Modifier.background(bg, RoundedCornerShape(Radius.md))
            .padding(horizontal = 8.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(ImageVector.vectorResource(icon), null, tint = fg, modifier = Modifier.size(18.dp))
        Text(text, color = fg, style = liveText(14, if (hot) 700 else 600))
    }
}

/**
 * Top middle while Twitch is live (SWIRL-296): a person icon with the viewer count, then the stream
 * title on one line, cut with "…" to the room the corner plates leave. The count is never cut: no
 * plate at all when the icon and the whole count do not fit.
 */
@Composable
internal fun ViewersPlate(info: ChannelInfo, modifier: Modifier = Modifier) {
    val count = thousandsText(info.viewers)
    val countStyle = liveText(14, 700)
    val countWidth = with(LocalDensity.current) { rememberTextMeasurer().measure(count, countStyle).size.width.toDp() }
    BoxWithConstraints(modifier) {
        // 2 x 14 dp plate padding, 18 dp icon, the two 8 dp gaps (the title's too, even when it gets no room).
        if (maxWidth < countWidth + 62.dp) return@BoxWithConstraints
        // One TalkBack node: "Viewers, 1 234, <title>".
        ScrimPlate(Modifier.semantics(mergeDescendants = true) {}) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Person, "Viewers", tint = SwTheme.colors.onScrim, modifier = Modifier.size(18.dp))
                Text(count, color = SwTheme.colors.onScrim, style = countStyle, maxLines = 1)
                Text(
                    info.title, color = Secondary, style = liveText(13, 500), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
        }
    }
}

/** A notice near the top (icon + words, never colour only); colour and icon follow its tone (SWIRL-377). */
@Composable
internal fun TroubleBannerView(banner: TroubleBanner, modifier: Modifier = Modifier, onAction: ((BannerAction) -> Unit)? = null) {
    Row(
        // Max, not fixed: the VPN text fits at font scale 1.3. Not wider: the banner must start right of
        // the status plate, so the AE/AF LOCK badge under that plate stays clear (SWIRL-317, S24 832dp).
        modifier = modifier.widthIn(max = 380.dp).background(banner.tone.colour(), RoundedCornerShape(Radius.lg)).padding(horizontal = 12.dp, vertical = 8.dp)
            // TalkBack reads a notice when it shows: a timed one is gone after 4 s (SWIRL-377).
            .semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val (icon, label) = when (banner.tone) {
            NoticeTone.INFO -> Icons.Filled.CheckCircle to "Info"
            NoticeTone.WARN -> Icons.Filled.Warning to "Warning"
            NoticeTone.ERROR -> Icons.Filled.Warning to "Error"
        }
        Icon(icon, contentDescription = label, tint = OnLight, modifier = Modifier.size(16.dp))
        // Compact: on a short phone it sits over the chat (SWIRL-377).
        Column {
            Text(banner.title, color = OnLight, style = liveText(12, 700))
            // Cap: a recovery message can be a long error chain; 5 lines stay above the bottom plates.
            Text(banner.body, color = OnLight, style = liveText(11, 500), maxLines = 5, overflow = TextOverflow.Ellipsis)
            // The fix as a button (SWIRL-371), dark on the yellow like the text.
            val action = banner.action
            if (action != null && onAction != null) {
                Button(
                    onClick = { onAction(action) },
                    colors = ButtonDefaults.buttonColors(containerColor = OnLight, contentColor = Color.White),
                ) { Text(action.label, style = liveText(14, 700)) }
            }
        }
    }
}

// Dark text reads on the dark theme's three (6.9:1 and up); the live screen is always dark.
@Composable
private fun NoticeTone.colour(): Color = when (this) {
    NoticeTone.INFO -> SwTheme.colors.statusGood
    NoticeTone.WARN -> SwTheme.colors.statusWarn
    NoticeTone.ERROR -> SwTheme.colors.statusBad
}

/** A short note on a plate (pre-live, hints). */
@Composable
internal fun NotePlate(text: String, modifier: Modifier = Modifier, content: @Composable () -> Unit = {}) {
    ScrimPlate(modifier) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(text, color = SwTheme.colors.onScrim, style = liveText(14, 600))
            content()
        }
    }
}
