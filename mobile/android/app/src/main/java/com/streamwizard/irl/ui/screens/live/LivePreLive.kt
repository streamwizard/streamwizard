package com.streamwizard.irl.ui.screens.live

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.screens.findActivity
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/** Camera, microphone and (Android 13+) the streaming notification, asked together. */
private val LIVE_PERMISSIONS = buildList {
    add(Manifest.permission.CAMERA)
    add(Manifest.permission.RECORD_AUDIO)
    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
}

/** What a pre-live note's button does (SWIRL-371); [label] is the button's text. */
enum class PreLiveAction(val label: String) {
    GRANT_CAMERA("Grant camera"),
    GRANT_MIC("Grant mic"),
    OPEN_INGEST_KEY("Ingest key"),
    OPEN_INTERNET_SETTINGS("Internet settings"),
}

/** The pre-live note: what is going on or why Go live is off, and the fix when the streamer can do one. */
data class PreLiveNote(val text: String, val action: PreLiveAction? = null)

/**
 * Before live: progress, or why Go live is off; null when there is nothing to say. The camera
 * first (nothing works without it), then stopping/starting and the camera pipeline, then no
 * internet ([LiveState.networks] empty; null is unknown, not offline), then the ingest key, then
 * a missing mic (the stream would go out silent), then the controller's last message.
 */
internal fun preLiveNote(state: LiveState): PreLiveNote? {
    val stream = state.stream
    val error = stream.pipeline?.error?.let(::plainPipelineError)
    return when {
        !state.cameraGranted -> PreLiveNote("Camera access is off", PreLiveAction.GRANT_CAMERA)
        stream.phase == StreamPhase.STOPPING -> PreLiveNote("Stopping…")
        !state.idle -> PreLiveNote("Starting…")
        stream.previewSize == null -> PreLiveNote(error ?: "Opening camera…")
        error != null -> PreLiveNote(error)
        state.networks?.isEmpty() == true -> NO_INTERNET
        state.keyStatus == KeyStatus.NONE || state.keyStatus == KeyStatus.PICK -> keyNote(state.keyStatus)
        !state.micGranted -> PreLiveNote("No mic: tap to fix", PreLiveAction.GRANT_MIC)
        else -> stream.message?.let { PreLiveNote(it) }
    }
}

/** No key on the account, or several and none picked (SWIRL-400): both fixed from the Network tab's Ingest key group. */
private fun keyNote(status: KeyStatus) =
    PreLiveNote(if (status == KeyStatus.NONE) IngestKeyText.NO_KEY else IngestKeyText.PICK_KEY, PreLiveAction.OPEN_INGEST_KEY)

internal val NO_INTERNET = PreLiveNote("No internet. Turn on Wi-Fi or mobile data.", PreLiveAction.OPEN_INTERNET_SETTINGS)

/**
 * Why Go live is off, from [LiveState.canGoLive]'s own conditions only (a tap on the dimmed button
 * and TalkBack say it), with its fix when there is one (SWIRL-378); null when it is on. No
 * internet or no mic never block it ([goLiveCheck] warns for those).
 */
internal fun goLiveBlockedReason(state: LiveState): PreLiveNote? {
    val stream = state.stream
    return when {
        state.canGoLive -> null
        !state.cameraGranted -> PreLiveNote("Camera access is off", PreLiveAction.GRANT_CAMERA)
        stream.phase == StreamPhase.STOPPING -> PreLiveNote("Stopping…")
        !state.idle -> PreLiveNote("Starting…")
        stream.previewSize == null -> PreLiveNote(stream.pipeline?.error?.let(::plainPipelineError) ?: "Opening camera…")
        state.keyStatus == null -> PreLiveNote("Checking your ingest key…")
        else -> keyNote(state.keyStatus)
    }
}

/** The encoder picker's reasons (`selectEncoder`) in plain words; other errors as they are. */
internal fun plainPipelineError(error: String): String = when {
    !error.startsWith("No hardware ") -> error
    error.endsWith(" on this device") -> "This phone can't stream video"
    else -> "This phone can't stream at this quality. Pick a lower one in Settings → Video."
}

/** What follows a Grant button's permission request. */
enum class PermissionFollowUp { NONE, OPEN_APP_SETTINGS }

/** Faster than this, no dialog was shown: Android answered for the streamer. */
internal const val NO_DIALOG_MS = 300L

/**
 * A Grant button always asks first. Still denied, no rationale and back within [NO_DIALOG_MS]:
 * Android stopped asking (two denies) and only the app's page in system Settings can grant it. A
 * dismissed first dialog also has no rationale, but it took longer, so it just asks again next time.
 */
internal fun permissionFollowUp(granted: Boolean, showRationale: Boolean, elapsedMs: Long): PermissionFollowUp =
    if (!granted && !showRationale && elapsedMs < NO_DIALOG_MS) PermissionFollowUp.OPEN_APP_SETTINGS else PermissionFollowUp.NONE

/** The Grant button's request in flight: which permission, since when (elapsed realtime ms). */
private class PendingGrant(var permission: String? = null, var sinceMs: Long = 0)

/**
 * Asks for [LIVE_PERMISSIONS] when the screen opens, re-checks camera and mic on every start (back
 * from system Settings, the note clears), and returns what the note and rail buttons call.
 * [onHint]: a short message when no screen can do it (no Settings app).
 */
@Composable
internal fun rememberPreLiveActions(
    state: LiveState,
    onPermissionResult: (Boolean, Boolean) -> Unit,
    onOpenIngestKey: () -> Unit,
    onHint: (String) -> Unit,
): (PreLiveAction) -> Unit {
    val context = LocalContext.current
    fun granted(p: String) = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED
    fun open(intent: Intent) = try {
        context.startActivity(intent)
    } catch (e: ActivityNotFoundException) {
        Log.w("SwirlLive", "no screen for ${intent.action}")
        onHint("No settings screen on this phone. Open Settings yourself.")
    }
    val pending = remember { PendingGrant() }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        onPermissionResult(
            result[Manifest.permission.CAMERA] ?: granted(Manifest.permission.CAMERA),
            result[Manifest.permission.RECORD_AUDIO] ?: granted(Manifest.permission.RECORD_AUDIO),
        )
        val asked = pending.permission ?: return@rememberLauncherForActivityResult
        pending.permission = null
        val rationale = context.findActivity()?.let { ActivityCompat.shouldShowRequestPermissionRationale(it, asked) } ?: false
        val followUp = permissionFollowUp(result[asked] ?: granted(asked), rationale, SystemClock.elapsedRealtime() - pending.sinceMs)
        if (followUp == PermissionFollowUp.OPEN_APP_SETTINGS) {
            open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        }
    }
    LaunchedEffect(Unit) {
        val missing = LIVE_PERMISSIONS.filterNot(::granted)
        if (missing.isEmpty()) onPermissionResult(true, true) else launcher.launch(missing.toTypedArray())
    }
    val latest by rememberUpdatedState(state)
    LifecycleStartEffect(Unit) {
        val camera = granted(Manifest.permission.CAMERA)
        val mic = granted(Manifest.permission.RECORD_AUDIO)
        if (camera != latest.cameraGranted || mic != latest.micGranted) onPermissionResult(camera, mic)
        onStopOrDispose {}
    }
    fun fix(permission: String) {
        pending.permission = permission
        pending.sinceMs = SystemClock.elapsedRealtime()
        launcher.launch(arrayOf(permission))
    }
    return { action ->
        when (action) {
            PreLiveAction.GRANT_CAMERA -> fix(Manifest.permission.CAMERA)
            PreLiveAction.GRANT_MIC -> fix(Manifest.permission.RECORD_AUDIO)
            PreLiveAction.OPEN_INGEST_KEY -> onOpenIngestKey()
            PreLiveAction.OPEN_INTERNET_SETTINGS -> open(
                Intent(if (Build.VERSION.SDK_INT >= 29) Settings.Panel.ACTION_INTERNET_CONNECTIVITY else Settings.ACTION_WIRELESS_SETTINGS),
            )
        }
    }
}

/** The pre-live note; with an action the whole plate is one button, its label on a light pill. */
@Composable
internal fun PreLiveNotePlate(note: PreLiveNote, onAction: (PreLiveAction) -> Unit, modifier: Modifier = Modifier) {
    val action = note.action ?: return NotePlate(note.text, modifier)
    NotePlate(
        note.text,
        modifier.clip(RoundedCornerShape(Radius.lg)).clickable(role = Role.Button, onClickLabel = action.label) { onAction(action) },
    ) {
        Text(
            action.label, color = OnLight, style = liveText(14, 700),
            modifier = Modifier.background(SwTheme.colors.onScrim, RoundedCornerShape(Radius.lg)).padding(horizontal = 14.dp, vertical = 8.dp),
        )
    }
}
