package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.net.LiveSession

/** Debug-only screen for SWIRL-46. Shows session metadata, never the secret. */
@Composable
fun SessionDebugScreen(
    state: SessionDebugState,
    onGetSession: () -> Unit,
    onEndSession: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Stream session (debug)", style = MaterialTheme.typography.headlineSmall)
        Text("Uses your account's ingest key (Settings → Network).", style = MaterialTheme.typography.bodyMedium)
        Button(
            enabled = !state.busy,
            onClick = onGetSession,
        ) { Text(if (state.busy) "Working…" else "Get session") }

        state.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        state.session?.let { SessionDetails(it) }
        if (state.session != null) {
            OutlinedButton(enabled = !state.busy, onClick = onEndSession) { Text("End session") }
        }
        OutlinedButton(onClick = onBack) { Text("Back") }
    }
}

@Composable
private fun SessionDetails(session: LiveSession) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Session id: ${session.sessionId}")
        session.ingest.forEach { Text("Ingest: ${it.host}:${it.port}") }
        Text("Expires: ${session.expiresAt}")
        Text("Protocol version: ${session.protocolVersion}")
        Text("Latency budget: ${session.latencyBudgetMs} ms" + if (session.latencyIsFallback) " (fallback: none in the response)" else "")
        Text("secret: ${session.secret.size} bytes received")
    }
}
