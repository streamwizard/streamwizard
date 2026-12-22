package com.streamwizard.irl.ui.screens

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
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

/** `PowerManager.isIgnoringBatteryOptimizations`, read again whenever the screen resumes. */
@Composable
internal fun rememberBatteryOptimisationExempt(context: Context): Boolean {
    fun read() = context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
    var exempt by remember { mutableStateOf(read()) }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) exempt = read() }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    return exempt
}

/**
 * Debug (SWIRL-197): the microphone ("Mic: USB headset / Arctis Nova Pro Wireless", "Mic: phone")
 * and, for an external one, its delay in ms (0..500), saved for that device.
 */
/**
 * Per-link limits (SWIRL-37): the video is split over the links automatically; a "Max share" slider
 * per link kind (100 = no limit) and the choice for when the other links drop out.
 */
@Composable
internal fun LinkLimitsControl(
    limits: LinkLimits,
    onLimit: (LinkTransport, Int) -> Unit,
    onDone: () -> Unit,
    onKeep: (Boolean) -> Unit,
) {
    Text(LINK_LIMITS_TITLE, style = MaterialTheme.typography.bodySmall)
    for (t in LinkTransport.entries) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(linkLimitText(t, limits.limit(t)), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(0.35f))
            Slider(
                value = limits.limit(t).toFloat(),
                onValueChange = { onLimit(t, it.roundToInt()) },
                onValueChangeFinished = onDone,
                valueRange = 0f..LinkLimits.MAX.toFloat(),
                modifier = Modifier.weight(0.65f),
            )
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Switch(checked = limits.whenAlone == WhenAlone.KEEP_LIMIT, onCheckedChange = onKeep)
        Text(KEEP_LIMIT_LABEL, style = MaterialTheme.typography.bodySmall)
    }
}

/** Debug (SWIRL-212): the manual link shares switch and, when on, a 0..100 slider per link kind. */
@Composable
internal fun LinkSharesControl(
    shares: LinkShares,
    onEnabled: (Boolean) -> Unit,
    onShare: (LinkTransport, Int) -> Unit,
    onDone: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Switch(checked = shares.enabled, onCheckedChange = onEnabled)
        Text("Manual link shares (debug)", style = MaterialTheme.typography.bodySmall)
    }
    if (!shares.enabled) return
    for (t in LinkTransport.entries) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(linkShareText(t, shares.share(t)), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(0.35f))
            Slider(
                value = shares.share(t).toFloat(),
                onValueChange = { onShare(t, it.roundToInt()) },
                onValueChangeFinished = onDone,
                valueRange = 0f..LinkShares.MAX.toFloat(),
                modifier = Modifier.weight(0.65f),
            )
        }
    }
}

@Composable
internal fun MicDelayRow(state: StreamTestState, onText: (String) -> Unit, onSave: () -> Unit) {
    val mic = state.mic
    val label = mic?.label ?: "unknown"
    if (mic?.external != true) {
        Text("Mic: $label (no delay setting)", style = MaterialTheme.typography.bodySmall)
        return
    }
    Text("Mic: $label", style = MaterialTheme.typography.bodySmall)
    val parsed = parseMicDelayMs(state.micDelayText)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = state.micDelayText,
            onValueChange = onText,
            label = { Text("Mic delay (ms)") },
            singleLine = true,
            isError = parsed == null,
            supportingText = { Text(if (parsed == null) "0 to 500" else "saved: ${state.micDelaySavedMs} ms") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.weight(1f),
        )
        OutlinedButton(enabled = parsed != null && parsed != state.micDelaySavedMs, onClick = onSave) { Text("Save") }
    }
}
