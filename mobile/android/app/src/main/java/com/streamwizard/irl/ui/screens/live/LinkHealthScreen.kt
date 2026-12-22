package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import java.util.Locale

/** Sample rows for the preview and tests; the live screen uses linkHealth(stream.links). */
object FakeLinkHealth {
    val rows: List<LinkHealthRow> = listOf(
        LinkHealthRow("Wi-Fi", LinkHealthState.UP, null, kbps = 4_800, rttMs = 38, lossPct = 0.2, sharePct = 62.0, primary = true, bars = 3),
        LinkHealthRow("Cellular", LinkHealthState.WEAK, null, kbps = 1_900, rttMs = 340, lossPct = 3.1, sharePct = 38.0, primary = false, bars = 1),
        LinkHealthRow("USB / Ethernet", LinkHealthState.DOWN, "Down 0:42", kbps = 0, rttMs = null, lossPct = 0.0, sharePct = 0.0, primary = false, bars = 0),
    )
}

/** "38 ms", or "—" before the first RTT sample. */
fun rttText(rttMs: Long?): String = rttMs?.let { "$it ms" } ?: "—"

/** "3.1 %". */
fun percentText(pct: Double): String = String.format(Locale.US, "%.1f %%", pct)

/** An UP backup link that carries none of the stream; the links plate shows "Idle" for it too. */
fun isIdle(r: LinkHealthRow): Boolean = r.state == LinkHealthState.UP && !r.primary && r.sharePct == 0.0

/** The sent bitrate, or "Idle" for an idle backup (as the links plate). */
fun sentText(r: LinkHealthRow): String = if (isIdle(r)) "Idle" else kbpsText(r.kbps)

/** The state word: "Up", "Idle", "Weak", the link's downText ("Down 0:42", [CONNECTING]), or a pre-live word. */
fun stateText(r: LinkHealthRow): String = r.word ?: when (r.state) {
    LinkHealthState.UP -> if (isIdle(r)) "Idle" else "Up"
    LinkHealthState.WEAK -> "Weak"
    LinkHealthState.DOWN -> r.downText ?: downText(null)
}

/**
 * The link detail sheet's body (SWIRL-294, SWIRL-318): one block per link, thin dividers between.
 * Opened from the links plate; it sits inside the live screen, so camera and stream keep running.
 * [delay]: the auto-grow line ([autoGrowDelayText], SWIRL-392); null (auto-grow off) shows nothing.
 * [canReset] ([canResetDelay]) enables its "Back to normal delay", which calls [onReset] (SWIRL-391).
 */
@Composable
internal fun LinkDetails(rows: List<LinkHealthRow>, delay: String? = null, canReset: Boolean = false, onReset: () -> Unit = {}) {
    Column {
        rows.forEachIndexed { i, r ->
            if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            LinkBlock(r)
        }
        if (rows.any { it.word != null }) {
            // Before live nothing is measured yet.
            Text("Sent, RTT and loss show once you are live.", color = SwTheme.colors.mutedForeground, style = liveText(14, 500), modifier = Modifier.padding(top = 4.dp))
        }
        delay?.let { AutoGrowDelay(it, canReset, onReset) }
        LocalLiveDebug.current?.linkDetailsGroup?.invoke()
    }
}

/** The auto-grow readout and its reset button (SWIRL-392, SWIRL-391). */
@Composable
private fun AutoGrowDelay(text: String, canReset: Boolean, onReset: () -> Unit) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Stream delay", color = SwTheme.colors.onScrim, style = liveText(16, 700))
        Text(text, color = SwTheme.colors.onScrim, style = liveText(15, 600))
        OutlinedButton(onClick = onReset, enabled = canReset, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Back to normal delay") }
    }
}

@Composable
private fun LinkBlock(r: LinkHealthRow) {
    val (color, icon) = when {
        r.downText == CONNECTING -> SwTheme.colors.mutedForeground to Icons.Filled.Refresh
        // Pre-live "No network" / "Standby" is no alarm (as the links plate): neutral, the word says it.
        r.word != null && r.state == LinkHealthState.DOWN -> SwTheme.colors.mutedForeground to Icons.Filled.Close
        r.state == LinkHealthState.UP -> SwTheme.colors.statusGood to Icons.Filled.CheckCircle
        r.state == LinkHealthState.WEAK -> SwTheme.colors.statusWarn to Icons.Filled.Warning
        else -> SwTheme.colors.statusBad to Icons.Filled.Close
    }
    val big = LocalDensity.current.fontScale > 1.3f
    Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(r.label, color = SwTheme.colors.onScrim, style = liveText(16, 700))
            if (r.primary) {
                Text(
                    "primary",
                    color = OnLight,
                    style = liveText(12, 700),
                    modifier = Modifier.background(SwTheme.colors.onScrim, RoundedCornerShape(Radius.sm)).padding(horizontal = 8.dp, vertical = 2.dp),
                )
            }
            if (!big) {
                Box(Modifier.weight(1f))
                Icon(icon, null, tint = color, modifier = Modifier.size(18.dp))
                Text(stateText(r), color = color, style = liveText(15, 700))
            }
        }
        // Large font: the state on its own line, else it squeezes to a letter per line.
        if (big) {
            Row(Modifier.semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = color, modifier = Modifier.size(18.dp))
                Text(stateText(r), color = color, style = liveText(15, 700))
            }
        }
        r.radio?.let { Text(it, color = SwTheme.colors.mutedForeground, style = liveText(13, 500)) }
        if (r.word == null) {
            Row { Field("Sent", sentText(r), Modifier.weight(1f)); Field("RTT", rttText(r.rttMs), Modifier.weight(1f)) }
            Row { Field("Loss", percentText(r.lossPct), Modifier.weight(1f)); Field("Share", percentText(r.sharePct), Modifier.weight(1f)) }
        }
    }
}

/** Name above value, so a 2x2 grid fits the sheet at large font too. */
@Composable
private fun Field(name: String, value: String, modifier: Modifier) {
    Column(modifier.semantics(mergeDescendants = true) {}) {
        Text(name, color = SwTheme.colors.mutedForeground, style = liveText(12, 500))
        Text(value, color = SwTheme.colors.onScrim, style = liveText(15, 600))
    }
}

/** A grey stand-in for the camera picture. */
private val PreviewPicture = Color(0xFF8A9AA6)

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LinkSheetPreview() = StreamWizardTheme {
    Box(Modifier.fillMaxSize().background(PreviewPicture)) {
        LiveSheet(FakeLinkHealth.rows, "Link details", onClose = {}, SheetAnchor.BottomStart) { LinkDetails(it) }
    }
}

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LinkSheetPreLivePreview() = StreamWizardTheme {
    Box(Modifier.fillMaxSize().background(PreviewPicture)) {
        LiveSheet(preLiveLinkRows(setOf(LinkKind.WIFI), cellularStandby = true), "Link details", onClose = {}, SheetAnchor.BottomStart) { LinkDetails(it) }
    }
}

@Preview(widthDp = 915, heightDp = 412, fontScale = 1.3f)
@Composable
private fun LinkSheetLargeFontPreview() = StreamWizardTheme {
    Box(Modifier.fillMaxSize().background(PreviewPicture)) {
        LiveSheet(FakeLinkHealth.rows, "Link details", onClose = {}, SheetAnchor.BottomStart) { LinkDetails(it) }
    }
}
