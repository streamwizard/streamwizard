package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.settings.KeyStatus
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.PowerManager
import android.os.Build
import android.provider.Settings
import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.streamwizard.irl.R
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.ui.screens.live.CloudObsControl
import com.streamwizard.irl.ui.screens.live.CloudObsView
import com.streamwizard.irl.ui.screens.live.cloudObsText
import com.streamwizard.irl.auth.AccountUser
import com.streamwizard.irl.ui.UserAvatar
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme

/** Not known before the first battery broadcast. */
private const val UNKNOWN = "—"

/** Text on the live colour, as on the "LIVE" pill (ui/theme/Components.kt). */
private val OnLive = Color(0xFF0A0A0A)

/**
 * Home (SWIRL-290, Penpot board "Home"): live network and battery data while shown, what is still
 * missing before a stream (SWIRL-365), and the way back to the stream while [live].
 */
@Composable
fun HomeScreen(
    user: AccountUser?,
    maxBitrateKbps: Int,
    videoHeight: Int,
    videoFps: Int,
    keyStatus: KeyStatus?,
    live: Boolean,
    onOpenSettings: () -> Unit,
    onOpenIngestKey: () -> Unit,
    onGoLive: () -> Unit,
    onBackToStream: () -> Unit,
    fahrenheit: Boolean = false,
    /** The account's Cloud OBS (SWIRL-414/415), shared with the live view. */
    cloudObs: CloudObsControl,
    /** Above the headline while not live ([CutOffNotice]). */
    notice: @Composable () -> Unit = {},
) {
    val context = LocalContext.current
    val battery by rememberBattery()
    val cloudObsView by rememberCloudObs(cloudObs)
    // The tile shows the error; the live view's hint then skips it.
    LaunchedEffect(cloudObsView.error) { if (cloudObsView.error != null) cloudObs.errorShown() }
    HomeContent(
        name = user?.displayName,
        avatarUrl = user?.avatarUrl,
        rows = connectionRows(rememberNetworksSeen()),
        maxBitrate = bitrateText(maxBitrateKbps),
        video = videoText(videoHeight, videoFps),
        battery = battery,
        fahrenheit = fahrenheit,
        keyStatus = keyStatus,
        live = live,
        cloudObs = cloudObsView,
        onStartCloudObs = { cloudObs.start() },
        onOpenSettings = onOpenSettings,
        onOpenIngestKey = onOpenIngestKey,
        onGoLive = onGoLive,
        onBackToStream = onBackToStream,
        onConnect = { openInternetSettings(context) },
        notice = notice,
    )
}

/** The Cloud OBS state, asked while Home is started ([CloudObsControl.poll]), as the live view. */
@Composable
private fun rememberCloudObs(control: CloudObsControl): State<CloudObsView> {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(control, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { control.poll() } }
    return control.view.collectAsState()
}

/** The internet panel (10+), else the wireless settings page. */
private fun openInternetSettings(context: Context) {
    val panel = if (Build.VERSION.SDK_INT >= 29) Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY) else null
    for (intent in listOfNotNull(panel, Intent(Settings.ACTION_WIRELESS_SETTINGS))) {
        try {
            context.startActivity(intent)
            return
        } catch (e: ActivityNotFoundException) {
            // Next one.
        }
    }
}

@Composable
internal fun HomeContent(
    name: String?,
    rows: List<ConnectionRow>,
    maxBitrate: String,
    video: String,
    battery: BatteryInfo?,
    fahrenheit: Boolean = false,
    keyStatus: KeyStatus? = KeyStatus.READY,
    live: Boolean = false,
    cloudObs: CloudObsView = CloudObsView(),
    onStartCloudObs: () -> Unit = {},
    onOpenSettings: () -> Unit,
    onGoLive: () -> Unit,
    onBackToStream: () -> Unit = {},
    avatarUrl: String? = null,
    onConnect: () -> Unit = {},
    // The Ingest key group is on the Network tab, not the tab Settings opens on.
    onOpenIngestKey: () -> Unit = onOpenSettings,
    notice: @Composable () -> Unit = {},
) {
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    // A start in flight reads as starting before the server says so.
    val obsState = if (cloudObs.busy) CloudObsState.STARTING else cloudObs.state
    val readiness = homeReadiness(rows.any { it.validated }, keyStatus, signedIn = name != null, cloudObs = obsState)
    // One structure in both orientations: the cards scroll, the button stays under them.
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Spacing.space4)) {
        if (live) LiveBar(onBackToStream)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Spacer(Modifier.height(Spacing.space6))
            Header(name, avatarUrl, live, onOpenSettings)
            Spacer(Modifier.height(Spacing.space6))
            if (!live) notice()
            Text(if (live) "You're live" else readiness.headline, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(Spacing.space1))
            Text(summaryText(rows), fontSize = 15.sp, color = SwTheme.colors.mutedForeground)
            if (!live) Checklist(readiness.missing, onConnect, onOpenIngestKey, onStartCloudObs)
            Cards(rows, maxBitrate, video, battery, fahrenheit, cloudObs)
        }
        BottomButton(if (live) "Back to stream" else "Open camera", if (live) onBackToStream else onGoLive)
        if (landscape || live) {
            Spacer(Modifier.height(if (landscape) Spacing.space4 else Spacing.space8))
        } else {
            Text(
                "Turn the phone sideways. The stream starts in landscape.",
                fontSize = 13.sp,
                color = SwTheme.colors.mutedForeground,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = Spacing.space3, bottom = Spacing.space8),
            )
        }
    }
}

@Composable
private fun LiveBar(onBackToStream: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(top = Spacing.space2)
            .background(SwTheme.colors.colorThree, RoundedCornerShape(Radius.lg))
            .padding(start = Spacing.space4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("You're live", color = OnLive, fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        TextButton(
            onClick = onBackToStream,
            colors = ButtonDefaults.textButtonColors(contentColor = OnLive),
            modifier = Modifier.heightIn(min = Spacing.space12),
        ) { Text("Back to stream", fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
    }
}

@Composable
private fun Checklist(missing: List<MissingItem>, onConnect: () -> Unit, onOpenIngestKey: () -> Unit, onStartCloudObs: () -> Unit) {
    if (missing.isEmpty()) return
    Column(Modifier.padding(top = Spacing.space4), verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
        for (item in missing) {
            when (item) {
                MissingItem.NETWORK -> ChecklistButton("Connect to the internet", onConnect)
                MissingItem.NO_KEY -> ChecklistButton(IngestKeyText.NO_KEY, onOpenIngestKey)
                MissingItem.PICK_KEY -> ChecklistButton("Pick an ingest key", onOpenIngestKey)
                // Nothing to tap: a null user means the session is reconnecting.
                MissingItem.SIGN_IN -> Text("Signing in again…", fontSize = 15.sp, color = SwTheme.colors.mutedForeground)
                MissingItem.CLOUD_OBS_OFF -> ChecklistButton("Start Cloud OBS", onStartCloudObs)
                MissingItem.CLOUD_OBS_STARTING -> Text("Cloud OBS is starting…", fontSize = 15.sp, color = SwTheme.colors.mutedForeground)
            }
        }
    }
}

@Composable
private fun ChecklistButton(label: String, onClick: () -> Unit) {
    OutlinedButton(onClick = onClick, shape = RoundedCornerShape(Radius.lg), modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space12)) {
        Text(label, fontSize = 15.sp)
    }
}

@Composable
private fun BottomButton(label: String, onClick: () -> Unit) {
    Button(onClick = onClick, shape = RoundedCornerShape(Radius.lg), modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space16)) {
        Icon(painterResource(R.drawable.ic_videocam), contentDescription = null, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(Spacing.space3))
        Text(label, fontSize = 18.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun Cards(rows: List<ConnectionRow>, maxBitrate: String, video: String, battery: BatteryInfo?, fahrenheit: Boolean, cloudObs: CloudObsView) {
    Spacer(Modifier.height(Spacing.space6))
    Card {
        SectionLabel("Connections")
        if (rows.isEmpty()) {
            Text(
                "No Wi-Fi or mobile data. Turn one on to go live.",
                fontSize = 13.sp,
                color = SwTheme.colors.mutedForeground,
                modifier = Modifier.padding(start = Spacing.space4, end = Spacing.space4, bottom = Spacing.space4),
            )
        }
        rows.forEachIndexed { i, row ->
            if (i > 0) HorizontalDivider(Modifier.padding(horizontal = Spacing.space4), color = MaterialTheme.colorScheme.outlineVariant)
            ConnectionLine(row)
        }
    }
    Spacer(Modifier.height(Spacing.space6))
    Card {
        SectionLabel("Stream")
        Row(
            Modifier.padding(start = Spacing.space4, end = Spacing.space4, bottom = Spacing.space4),
            horizontalArrangement = Arrangement.spacedBy(Spacing.space3),
        ) {
            Fact("Video", video)
            Fact("Max bitrate", maxBitrate)
        }
    }
    Spacer(Modifier.height(Spacing.space6))
    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.space3)) {
        Tile(R.drawable.ic_battery, "Battery", battery?.let { batteryText(it.percent) } ?: UNKNOWN, warn = battery?.let { batteryLow(it.percent) } == true)
        Tile(
            R.drawable.ic_thermometer,
            "Temperature",
            battery?.let { temperatureText(it.tenthsC, fahrenheit, it.thermalStatus) } ?: UNKNOWN,
            warn = battery?.let { homeHeatWord(it.thermalStatus) } != null,
        )
    }
    cloudObsText(cloudObs.state)?.let {
        Spacer(Modifier.height(Spacing.space3))
        Row {
            // SWIRL-415: the start's error shows in the tile until the next tap or the next state.
            Tile(R.drawable.ic_live_cloud, "Cloud OBS", cloudObs.error ?: it, warn = cloudObs.state == CloudObsState.OFF || cloudObs.error != null)
        }
    }
    Spacer(Modifier.height(Spacing.space6))
}

@Composable
private fun Header(name: String?, avatarUrl: String?, live: Boolean, onOpenSettings: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = Spacing.space12), verticalAlignment = Alignment.CenterVertically) {
        UserAvatar(name, avatarUrl)
        Spacer(Modifier.width(Spacing.space3))
        Column(Modifier.weight(1f)) {
            Text(name ?: "Signed in", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                when {
                    name == null -> "reconnecting…"
                    live -> "Twitch · live"
                    else -> "Twitch · offline"
                },
                fontSize = 13.sp,
                color = SwTheme.colors.mutedForeground,
            )
        }
        IconButton(onClick = onOpenSettings, modifier = Modifier.size(Spacing.space12)) {
            Icon(painterResource(R.drawable.ic_tune), contentDescription = "Settings", modifier = Modifier.size(22.dp))
        }
    }
}

@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = RoundedCornerShape(Radius.lg),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = SwTheme.colors.cardElevation,
        modifier = Modifier.fillMaxWidth(),
    ) { Column(content = content) }
}

@Composable
private fun SectionLabel(text: String) {
    Text(
        text,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        color = SwTheme.colors.mutedForeground,
        modifier = Modifier.padding(start = Spacing.space4, end = Spacing.space4, top = Spacing.space4, bottom = Spacing.space2),
    )
}

@Composable
private fun ConnectionLine(row: ConnectionRow) {
    val icon = if (row.transport == HomeTransport.WIFI) R.drawable.ic_wifi else R.drawable.ic_cellular
    Row(
        Modifier.fillMaxWidth().heightIn(min = Spacing.space12).padding(horizontal = Spacing.space4, vertical = Spacing.space1),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(Spacing.space3))
        Text(row.transport.label, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
        if (row.validated) {
            Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = SwTheme.colors.statusGood, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(Spacing.space1))
            Text("Good", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = SwTheme.colors.statusGood)
        } else {
            Text("No internet", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = SwTheme.colors.statusWarn)
        }
    }
}

@Composable
private fun RowScope.Fact(label: String, value: String) {
    Column(Modifier.weight(1f)) {
        Text(label, fontSize = 13.sp, color = SwTheme.colors.mutedForeground)
        Text(value, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun RowScope.Tile(@DrawableRes icon: Int, description: String, value: String, warn: Boolean, action: @Composable () -> Unit = {}) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = RoundedCornerShape(Radius.lg),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = SwTheme.colors.cardElevation,
        modifier = Modifier.weight(1f).heightIn(min = 44.dp),
    ) {
        Row(Modifier.semantics(mergeDescendants = true) {}.padding(horizontal = Spacing.space4, vertical = Spacing.space3), verticalAlignment = Alignment.CenterVertically) {
            val color = if (warn) SwTheme.colors.statusWarn else LocalContentColor.current
            Icon(painterResource(icon), contentDescription = description, tint = color, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(Spacing.space3))
            Text(value, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = color, modifier = Modifier.weight(1f))
            action()
        }
    }
}

@Preview(widthDp = 412, heightDp = 915)
@Preview(device = "spec:width=412dp,height=915dp,orientation=landscape")
@Composable
private fun HomePreview() = StreamWizardTheme {
    HomeContent(
        name = "Streamer",
        rows = listOf(ConnectionRow(HomeTransport.WIFI, true), ConnectionRow(HomeTransport.CELLULAR, false)),
        maxBitrate = bitrateText(6_000),
        video = videoText(1080, 30),
        battery = BatteryInfo(82, 312),
        cloudObs = CloudObsView(CloudObsState.OFF),
        onOpenSettings = {},
        onGoLive = {},
    )
}

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun HomeNotReadyPreview() = StreamWizardTheme {
    HomeContent(
        name = null,
        rows = listOf(ConnectionRow(HomeTransport.CELLULAR, false)),
        maxBitrate = bitrateText(2_500),
        video = videoText(720, 30),
        battery = BatteryInfo(15, 461, PowerManager.THERMAL_STATUS_CRITICAL),
        keyStatus = KeyStatus.NONE,
        onOpenSettings = {},
        onGoLive = {},
    )
}

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun HomeLivePreview() = StreamWizardTheme {
    HomeContent(
        name = "Streamer",
        rows = listOf(ConnectionRow(HomeTransport.WIFI, true), ConnectionRow(HomeTransport.CELLULAR, true)),
        maxBitrate = bitrateText(6_000),
        video = videoText(1080, 30),
        battery = BatteryInfo(64, 395),
        live = true,
        onOpenSettings = {},
        onGoLive = {},
    )
}
