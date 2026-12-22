package com.streamwizard.irl.ui.screens

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.Surface
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.audio.parseMicDelayMs
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkShares
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.stream.StreamPhase
import java.time.ZoneId
import kotlin.math.roundToInt
import com.streamwizard.irl.ui.theme.SwTheme

/** Camera, microphone and (Android 13+) the streaming notification, asked together. */
private val STREAM_TEST_PERMISSIONS = buildList {
    add(Manifest.permission.CAMERA)
    add(Manifest.permission.RECORD_AUDIO)
    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
}

/**
 * Debug screen for SWIRL-18 / SWIRL-98: camera + microphone through the Rust sender to the
 * ingest. Stream key (memory only, never shown) → session → Start / Stop; shows the sender's
 * state and stats. Landscape like Camera test, and the screen stays on while it is open.
 *
 * The stream runs in the foreground service, not in this screen: it keeps going when the app
 * goes to the background, the screen turns off, the preview goes or Back is pressed (the preview
 * is detached and attached again), and reopening the screen shows it. Only Stop here or in the
 * notification ends it. Shows whether the app is exempt from battery optimisation, with a button
 * to the system list (the app does not ask for the exemption itself), and the account token's
 * health (SWIRL-94); a sign-out during a stream shows a banner here instead of going to Login.
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
fun StreamTestScreen(
    state: StreamTestState,
    debugControls: Boolean,
    /** (camera, microphone, notifications) granted. */
    onPermissionResult: (Boolean, Boolean, Boolean) -> Unit,
    onPreviewSurface: (Surface?) -> Unit,
    onGetSession: () -> Unit,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onToggleMute: () -> Unit,
    onMaxBitrate: (kbps: Int) -> Unit,
    onIngestOverride: (String) -> Unit,
    /** Debug: the cellular link's ingest (SWIRL-35). */
    onCellularOverride: (String) -> Unit = {},
    onAllowSoftware: (Boolean) -> Unit,
    onBack: () -> Unit,
    /** Camera choice (SWIRL-107); works before and during a stream. */
    cameraState: CameraUiState,
    camera: CameraControl,
    /** The preview shows the GL stage's mixed PiP picture (SWIRL-347). */
    mixedPreview: Boolean = false,
    /** Debug: the frame timing trace for the next stream (SWIRL-194). */
    onFrameTrace: (Boolean) -> Unit = {},
    /** Debug: the location log for the next stream (SWIRL-198); called with true only once a location permission is granted. */
    onLocationLog: (Boolean) -> Unit = {},
    /** Debug: record the next stream on the phone (SWIRL-199). */
    onPhoneRecording: (Boolean) -> Unit = {},
    /** Debug: write the app log of the next stream to a file (SWIRL-200). */
    onAppLog: (Boolean) -> Unit = {},
    /** Debug: the "Mic delay (ms)" field's text and its Save (SWIRL-197). */
    onMicDelayText: (String) -> Unit = {},
    onSaveMicDelay: () -> Unit = {},
    /** Debug: manual link shares on/off, a slider moved, a drag ended (SWIRL-212); live during a stream. */
    onManualLinkShares: (Boolean) -> Unit = {},
    onLinkShare: (LinkTransport, Int) -> Unit = { _, _ -> },
    onLinkSharesDone: () -> Unit = {},
    /** Per-link limits (SWIRL-37): a "Max share" slider moved, a drag ended, the "keep" switch; live. */
    onLinkLimit: (LinkTransport, Int) -> Unit = { _, _ -> },
    onLinkLimitsDone: () -> Unit = {},
    onKeepLinkLimit: (Boolean) -> Unit = {},
) {
    val context = LocalContext.current
    LockLandscape(context, camera, pin = cameraState.orientationLock && state.stream.isLive)
    KeepScreenOn(context, live = state.stream.isLive)

    fun granted(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    fun notificationsGranted() = Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS)
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        onPermissionResult(
            result[Manifest.permission.CAMERA] ?: granted(Manifest.permission.CAMERA),
            result[Manifest.permission.RECORD_AUDIO] ?: granted(Manifest.permission.RECORD_AUDIO),
            if (Build.VERSION.SDK_INT >= 33) result[Manifest.permission.POST_NOTIFICATIONS] ?: notificationsGranted() else true,
        )
    }
    fun locationGranted() = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
    // Refused: the switch stays off and streaming is as without it.
    val locationLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        onLocationLog(locationGranted())
    }
    LaunchedEffect(Unit) {
        val missing = STREAM_TEST_PERMISSIONS.filterNot(::granted)
        if (missing.isEmpty()) onPermissionResult(true, true, true) else permissionLauncher.launch(missing.toTypedArray())
    }
    val batteryExempt = rememberBatteryOptimisationExempt(context)

    val stream = state.stream
    val phase = state.phase
    val idle = phase == StreamPhase.IDLE || phase == StreamPhase.READY
    val live = stream.isLive

    Row(modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(modifier = Modifier.weight(1.2f).fillMaxHeight(), contentAlignment = Alignment.Center) {
            val size = cameraState.previewSize ?: stream.previewSize
            when {
                !state.permissionGranted -> Text("Camera permission is needed for the stream test.")
                size == null -> Text(stream.pipeline?.error ?: "Opening camera…")
                else -> CameraPreviewWithGestures(size, onPreviewSurface, cameraState, camera, mixed = mixedPreview)
            }
        }
        Column(
            modifier = Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Stream test", style = MaterialTheme.typography.titleLarge)
            // Above the status: its text grows long while live and pushed the sliders out of reach (SWIRL-278).
            LinkLimitsControl(state.linkLimits, onLinkLimit, onLinkLimitsDone, onKeepLinkLimit)
            StreamStatusLine(stream)
            if (state.signedOutBanner) {
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(SIGNED_OUT_BANNER, modifier = Modifier.padding(12.dp))
                }
            }
            if (debugControls) {
                OutlinedTextField(
                    value = state.ingestOverride,
                    onValueChange = onIngestOverride,
                    label = { Text("Ingest override host:port (debug)") },
                    placeholder = { Text("empty = session ingest; emulator: 10.0.2.2:7000") },
                    singleLine = true,
                    enabled = idle,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = state.cellularOverride,
                    onValueChange = onCellularOverride,
                    label = { Text("Cellular link ingest host:port (debug)") },
                    placeholder = { Text("empty = same as the other links") },
                    singleLine = true,
                    enabled = idle,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth(),
                )
                LinkSharesControl(state.linkShares, onManualLinkShares, onLinkShare, onLinkSharesDone)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = state.allowSoftware, enabled = idle, onCheckedChange = onAllowSoftware)
                    Text("Allow software encoder (debug build only)", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = state.frameTrace, enabled = idle, onCheckedChange = onFrameTrace)
                    Text("Frame timing trace for the next stream (debug)", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(
                        checked = state.locationLog,
                        enabled = idle,
                        onCheckedChange = { on ->
                            when {
                                !on -> onLocationLog(false)
                                locationGranted() -> onLocationLog(true)
                                else -> locationLauncher.launch(
                                    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                                )
                            }
                        },
                    )
                    Text("Location log for the next stream (debug)", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = state.phoneRecording, enabled = idle, onCheckedChange = onPhoneRecording)
                    Text("Record on the phone for the next stream (debug)", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = state.appLog, enabled = idle, onCheckedChange = onAppLog)
                    Text("Write the app log of the next stream to a file (debug)", style = MaterialTheme.typography.bodySmall)
                }
                MicDelayRow(state, onMicDelayText, onSaveMicDelay)
                (state.frameTraceDir ?: state.locationLogDir ?: state.appLogDir)?.let { Text("Trace files: $it", style = MaterialTheme.typography.bodySmall) }
                state.phoneRecordingDir?.let { Text("Recordings: $it", style = MaterialTheme.typography.bodySmall) }
                state.phoneRecordingNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.tertiary) }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(enabled = idle, onClick = onGetSession) {
                    Text(if (phase == StreamPhase.GETTING_SESSION) "Working…" else "Get session")
                }
                if (live) {
                    Button(onClick = onStop) { Text("Stop") }
                } else {
                    Button(
                        enabled = state.canStart,
                        onClick = onStart,
                    ) { Text(if (phase == StreamPhase.STOPPING) "Stopping…" else "Start") }
                }
                OutlinedButton(onClick = onBack) { Text("Back") }
            }
            MicMuteControl(muted = stream.micMuted, onToggle = onToggleMute)
            MicChoicePicker(enabled = !live)
            MaxBitrateControl(maxKbps = stream.maxBitrateKbps, onSelect = onMaxBitrate)
            if (state.permissionGranted) CameraControls(cameraState, camera)
            state.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (!state.notificationsGranted) {
                Text(
                    "Notifications are off: no streaming notification (and no Stop there). The stream still runs; stop it here.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            val zone = remember { ZoneId.systemDefault() }
            Text(
                tokenHealthText(state.tokenHealth, zone),
                style = MaterialTheme.typography.bodySmall,
                color = if (state.tokenHealth is TokenHealth.Ok || state.tokenHealth == TokenHealth.Initializing) {
                    MaterialTheme.colorScheme.onSurface
                } else {
                    MaterialTheme.colorScheme.error
                },
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "Battery optimisation: ${if (batteryExempt) "exempt" else "not exempt"}",
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedButton(onClick = { openSettings(context, SettingsPage.BATTERY_OPTIMISATION) }) { Text("Battery settings") }
            }
            stream.session?.let { s ->
                Text(
                    "Session ${s.sessionId}, latency budget ${s.latencyMs} ms" + (if (s.latencyIsFallback) " (fallback)" else "") +
                        "\n" + s.ingest.joinToString("\n") { "Ingest ${it.host}:${it.port}" },
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            stream.pipeline?.let { p ->
                p.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                p.encoder?.takeIf { !it.hardware }?.let {
                    Text("SOFTWARE ENCODER (debug override): not for streaming", color = MaterialTheme.colorScheme.error)
                }
                p.audioOffReason?.takeIf { live }?.let { Text("Microphone off: $it", color = MaterialTheme.colorScheme.error) }
                p.encoder?.let { e ->
                    Text(
                        "${e.name} ${e.settings.codec.label} ${e.settings.width}x${e.settings.height}@${e.settings.frameRate}" +
                            (p.targetBitrateBps?.let { " ${it / 1000} kbit/s" } ?: ""),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            Text(
                streamTestStatsText(
                    status = stream.uplink,
                    stats = stream.senderStats,
                    sink = stream.sink,
                    target = stream.target,
                    streamingForUs = stream.streamingForUs,
                    preview = stream.pipeline?.takeIf { live }?.previewStatus(),
                    recovery = stream.takeIf { it.phase == StreamPhase.STREAMING }?.recoveryStatus(),
                    renewal = stream.takeIf { it.phase == StreamPhase.STREAMING }?.renewalStatus(),
                    encoderOutBps = stream.pipeline?.takeIf { live }?.stats?.bitrateBps,
                    media = stream.takeIf { it.phase == StreamPhase.STREAMING }?.mediaStatus(),
                    links = stream.links,
                ),
                style = SwTheme.type.code,
            )
        }
    }
}
