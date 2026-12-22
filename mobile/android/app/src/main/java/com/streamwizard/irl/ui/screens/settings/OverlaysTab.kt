package com.streamwizard.irl.ui.screens.settings

import android.Manifest
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayScene
import com.streamwizard.irl.overlay.allowedOverlayOrigin
import com.streamwizard.irl.stream.LocationLog
import com.streamwizard.irl.ui.screens.SayWhyBox
import com.streamwizard.irl.ui.screens.findActivity
import com.streamwizard.irl.ui.screens.live.PermissionFollowUp
import com.streamwizard.irl.ui.screens.live.permissionFollowUp
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme

/**
 * Web overlays (SWIRL-62): "Edit layout" (SWIRL-65: back to the live view with the layout canvas
 * open; not while [live]), the list with its switches (on the phone, SWIRL-358 also in the
 * stream), and "Add overlay".
 */
@Composable
internal fun OverlaysTab(editor: OverlayEditor, onEditLayout: () -> Unit = {}, live: Boolean = false) {
    val overlays by editor.overlays.collectAsState()
    val scenes by editor.scenes.collectAsState()
    LaunchedEffect(editor) { editor.reloadScenes() }
    EditLayoutGroup(onEditLayout, live)
    OverlaysContent(overlays, scenes, editor::setShown, editor::setInStream, editor::setShareLocation, editor::remove, editor::reloadScenes, editor::addScene, editor::addCustom, editor::sceneUrl)
}

@Composable
private fun EditLayoutGroup(onEditLayout: () -> Unit, live: Boolean) {
    SettingsGroup("Layout", footer = "Place and size each overlay over the camera view, and keep sets of them as layouts.") {
        SettingsBox {
            SayWhyBox(if (live) "Not while live. Stop the stream first." else null, "Edit layout") {
                OutlinedButton(onClick = onEditLayout, enabled = !live, modifier = Modifier.heightIn(min = Spacing.space12)) { Text("Edit layout") }
            }
        }
    }
}

@Composable
private fun OverlaysContent(
    overlays: List<Overlay>,
    scenes: ScenesState,
    onShown: (String, Boolean) -> Unit,
    onInStream: (String, Boolean) -> Unit,
    onShareLocation: (String, Boolean) -> Unit,
    onRemove: (String) -> Unit,
    onRetryScenes: () -> Unit,
    onAddScene: (OverlayScene) -> Unit,
    onAddCustom: (String, String, Int?, Int?) -> String?,
    sceneUrl: (OverlayScene) -> String,
) {
    SettingsGroup(
        "Overlays",
        footer = "Switched on: shown over the camera view. Send with stream: also in the video your viewers get. " +
            "Overlays stack in list order, the last one on top.",
    ) {
        if (overlays.isEmpty()) SettingsBox { Muted("No overlays yet. Add one below.") }
        overlayLoadWarning(overlays)?.let { warning ->
            SettingsBox { Text(warning, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium) }
            SettingsDivider()
        }
        overlays.forEachIndexed { i, overlay ->
            if (i > 0) SettingsDivider()
            OverlayRow(overlay, onShown, onInStream, onShareLocation, onRemove)
        }
    }
    var kind by rememberSaveable { mutableStateOf(OverlayKind.STREAMWIZARD) }
    SettingsGroup("Add overlay") {
        SettingsChoiceRow("Source", OverlayKind.entries, kind, { if (it == OverlayKind.STREAMWIZARD) "StreamWizard" else "Custom URL" }, { kind = it })
        SettingsDivider()
        SettingsBox {
            when (kind) {
                OverlayKind.STREAMWIZARD -> {
                    val urls = overlays.mapTo(HashSet()) { it.url }
                    SceneForm(scenes, { sceneUrl(it) in urls }, onRetryScenes, onAddScene)
                }
                OverlayKind.CUSTOM -> CustomForm(onAddCustom)
            }
        }
    }
}

@Composable
private fun OverlayRow(
    overlay: Overlay,
    onShown: (String, Boolean) -> Unit,
    onInStream: (String, Boolean) -> Unit,
    onShareLocation: (String, Boolean) -> Unit,
    onRemove: (String) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .padding(start = Spacing.space4, end = Spacing.space1, top = Spacing.space2, bottom = Spacing.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(overlay.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Muted(overlaySubtitle(overlay))
        }
        Spacer(Modifier.width(Spacing.space3))
        IconButton(onClick = { onRemove(overlay.id) }, modifier = Modifier.size(Spacing.space12)) {
            Icon(Icons.Filled.Delete, contentDescription = "Remove ${overlay.name}", tint = MaterialTheme.colorScheme.error)
        }
    }
    SettingsSwitchRow("Show on camera view", overlay.showOnPhone, { onShown(overlay.id, it) })
    // SWIRL-358: only an overlay that is switched on can go into the stream.
    SettingsSwitchRow(
        "Send with stream",
        overlay.inStream,
        { onInStream(overlay.id, it) },
        supporting = if (overlay.showOnPhone) null else "Switch on “Show on camera view” first.",
        enabled = overlay.showOnPhone,
    )
    ShareLocationRow(overlay, onShareLocation)
}

private val LOCATION_PERMISSIONS = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/** SWIRL-387: on asks for location first (fine or coarse is enough) and stays off without it. */
@Composable
private fun ShareLocationRow(overlay: Overlay, onShareLocation: (String, Boolean) -> Unit) {
    val context = LocalContext.current
    // Android stopped showing the dialog (denied twice): only the app's page in system settings can grant it now.
    var blocked by rememberSaveable(overlay.id) { mutableStateOf(false) }
    var askedAt by remember { mutableLongStateOf(0L) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (LocationLog.permissionGranted(context)) {
            blocked = false
            onShareLocation(overlay.id, true)
            return@rememberLauncherForActivityResult
        }
        val rationale = context.findActivity()?.let { a -> LOCATION_PERMISSIONS.any { ActivityCompat.shouldShowRequestPermissionRationale(a, it) } } ?: false
        blocked = permissionFollowUp(false, rationale, SystemClock.elapsedRealtime() - askedAt) == PermissionFollowUp.OPEN_APP_SETTINGS
    }
    SettingsSwitchRow(
        "Share location with this overlay",
        overlay.shareLocation,
        { on ->
            when {
                !on -> onShareLocation(overlay.id, false)
                LocationLog.permissionGranted(context) -> {
                    blocked = false
                    onShareLocation(overlay.id, true)
                }
                else -> {
                    askedAt = SystemClock.elapsedRealtime()
                    launcher.launch(LOCATION_PERMISSIONS)
                }
            }
        },
        // Revoking a permission kills the process, so a check at composition is fresh enough.
        supporting = if (blocked && !overlay.shareLocation) {
            "Location is blocked for StreamWizard. Allow it in Android settings, then switch this on."
        } else if (overlay.shareLocation && !LocationLog.permissionGranted(context)) {
            "Location is off for StreamWizard, so the page gets no position. Allow it in Android settings."
        } else {
            "The page can read your position. Off by default."
        },
    )
}

/** SWIRL-464: no cap on overlays, but with two or more on each one costs the phone (a WebView each). */
internal fun overlayLoadWarning(overlays: List<Overlay>): String? {
    val on = overlays.count { it.showOnPhone }
    return if (on < 2) null else "$on overlays on. Each one adds load, heat and battery use on the phone."
}

/** StreamWizard scenes all live on one host, so only the size; a custom URL shows its host only (the rest may be a credential). */
internal fun overlaySubtitle(overlay: Overlay): String = when (overlay.kind) {
    OverlayKind.STREAMWIZARD -> "StreamWizard scene · ${overlay.width}×${overlay.height}"
    OverlayKind.CUSTOM -> "Custom URL · ${allowedOverlayOrigin(overlay.url, debug = true)?.host.orEmpty()} · ${overlay.width}×${overlay.height}"
}

private val previewOverlays = listOf(
    Overlay("1", OverlayKind.STREAMWIZARD, "Main scene", "https://overlay.streamwizard.org/x", 1920, 1080, showOnPhone = true, inStream = true),
    Overlay("2", OverlayKind.CUSTOM, "Sound alerts", "https://alerts.example.com/w", 1280, 720, shareLocation = true),
)
private val previewScenes = listOf(OverlayScene("a", "Main scene", "x", 1920, 1080), OverlayScene("b", "Just chatting", "y", 1280, 720))

@Preview(backgroundColor = 0xFF0A0A0A, showBackground = true, widthDp = 420)
@Composable
private fun OverlaysTabPreview() = StreamWizardTheme(darkTheme = true) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
        OverlaysContent(previewOverlays, ScenesState.Loaded(previewScenes), { _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, { _, _, _, _ -> null }, { it.slug })
    }
}

@Preview(backgroundColor = 0xFF0A0A0A, showBackground = true, widthDp = 420)
@Composable
private fun OverlaysTabEmptyPreview() = StreamWizardTheme(darkTheme = true) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
        OverlaysContent(emptyList(), ScenesState.Failed, { _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, { _, _, _, _ -> null }, { it.slug })
    }
}
