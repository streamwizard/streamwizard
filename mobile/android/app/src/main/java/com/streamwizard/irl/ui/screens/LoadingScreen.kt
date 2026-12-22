package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val SLOW_LOAD_MS = 10_000L

/**
 * Shown while the stored session loads at start-up; offers [onRetry] when that takes over 10 s.
 * [onRetry] returns false when the app must keep waiting (a stored session is still loading).
 */
@Composable
fun LoadingScreen(onRetry: suspend () -> Boolean) {
    val scope = rememberCoroutineScope()
    var slow by remember { mutableStateOf(false) }
    var retrying by remember { mutableStateOf(false) }
    var waiting by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(SLOW_LOAD_MS)
        slow = true
    }
    Column(
        modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(Spacing.space6),
        verticalArrangement = Arrangement.spacedBy(Spacing.space4, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BrandLogo()
        CircularProgressIndicator()
        if (slow) {
            Text(if (waiting) "Still connecting to StreamWizard…" else "Still loading…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(
                onClick = {
                    retrying = true
                    scope.launch {
                        try { if (!onRetry()) waiting = true } finally { retrying = false }
                    }
                },
                enabled = !retrying,
            ) { Text("Retry") }
        }
    }
}

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun LoadingScreenPreview() = StreamWizardTheme { LoadingScreen(onRetry = { false }) }
