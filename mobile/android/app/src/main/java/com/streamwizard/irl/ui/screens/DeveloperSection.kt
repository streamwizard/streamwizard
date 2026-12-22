package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.auth.displayNameOf
import com.streamwizard.irl.crash.CrashReporting
import com.streamwizard.irl.media.GlBypassSwitch
import com.streamwizard.irl.net.ApiException
import com.streamwizard.irl.net.ApiUser
import com.streamwizard.irl.ui.screens.settings.SettingsSwitchRow
import com.streamwizard.irl.ui.theme.Spacing
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/** Debug tools that used to sit on Home (moved in SWIRL-290). */
@Composable
fun DeveloperSection(
    onCheckApi: suspend () -> String,
    onOpenSessionDebug: () -> Unit,
    onOpenCameraTest: () -> Unit,
    onOpenStreamTest: () -> Unit,
    onMicLatencyTest: suspend () -> String,
) {
    val scope = rememberCoroutineScope()
    var checking by remember { mutableStateOf(false) }
    var apiResult by remember { mutableStateOf<String?>(null) }
    var measuring by remember { mutableStateOf(false) }
    var micResult by remember { mutableStateOf<String?>(null) }
    Column {
        // The "Developer" heading is the settings group around this (SWIRL-298).
        OutlinedButton(
            enabled = !checking,
            onClick = {
                checking = true
                scope.launch {
                    apiResult = try {
                        onCheckApi()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        describeApiError(e)
                    } finally {
                        checking = false
                    }
                }
            },
        ) { Text(if (checking) "Checking…" else "Check API") }
        apiResult?.let { Text(it, modifier = Modifier.padding(top = Spacing.space2)) }
        OutlinedButton(onClick = onOpenSessionDebug, modifier = Modifier.padding(top = Spacing.space2)) { Text("Stream session (debug)") }
        OutlinedButton(onClick = onOpenCameraTest, modifier = Modifier.padding(top = Spacing.space2)) { Text("Camera test") }
        OutlinedButton(onClick = onOpenStreamTest, modifier = Modifier.padding(top = Spacing.space2)) { Text("Stream test") }
        // SWIRL-197: buzz + shake from the vibration motor, audio stamps vs accelerometer (~18 s).
        OutlinedButton(
            enabled = !measuring,
            modifier = Modifier.padding(top = Spacing.space2),
            onClick = {
                measuring = true
                scope.launch {
                    micResult = try {
                        onMicLatencyTest()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        "Mic latency test failed: ${e.javaClass.simpleName}"
                    } finally {
                        measuring = false
                    }
                }
            },
        ) { Text(if (measuring) "Measuring…" else "Mic latency test") }
        micResult?.let { Text(it, modifier = Modifier.padding(top = Spacing.space2)) }
        // SWIRL-373: A/B of the GL bypass on the phone; read at the next camera start.
        val context = LocalContext.current
        var glBypass by remember { mutableStateOf(GlBypassSwitch.isOn(context)) }
        SettingsSwitchRow(
            title = "Skip the GL stage",
            checked = glBypass,
            onCheckedChange = { glBypass = it; GlBypassSwitch.set(context, it) },
            supporting = "Camera straight into the encoder when nothing is drawn (orientation lock on, no PiP or overlay). From the next camera start.",
        )
        if (BuildConfig.DEBUG) CameraPowerSection()
        if (BuildConfig.DEBUG) PipePowerSection()
        // Crash reporting check (SWIRL-125): both must arrive in Sentry with a readable trace.
        OutlinedButton(onClick = CrashReporting::testRustPanic, modifier = Modifier.padding(top = Spacing.space2)) { Text("Test Rust panic") }
        OutlinedButton(onClick = { throw IllegalStateException("Test crash (SWIRL-125)") }, modifier = Modifier.padding(top = Spacing.space2)) { Text("Test crash") }
    }
}

/** UI text for a successful `/auth/v1/user` call: user id plus name/email only. */
fun ApiUser.describe(): String = buildString {
    append("API OK\nUser id: ").append(id)
    displayNameOf(userMetadata, null)?.let { append("\nName: ").append(it) }
    email?.let { append("\nEmail: ").append(it) }
}

fun describeApiError(e: Exception): String = when (e) {
    is ApiException -> "API check failed: HTTP ${e.status} (${e.message})"
    else -> "API check failed: ${e.javaClass.simpleName}"
}
