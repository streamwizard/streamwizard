package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.audio.MicNotice
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.stream.streamNotificationText
import com.streamwizard.irl.stream.streamStatusIsProblem

/**
 * The stream's one status line while live, the same text as the notification (SWIRL-123:
 * camera / encoder / microphone failures first, then session recovery, then the sender; the mute
 * and audio problems after it, then the mic choice notice, SWIRL-115). Red while something is wrong.
 */
@Composable
fun StreamStatusLine(stream: StreamState, modifier: Modifier = Modifier) {
    if (!stream.isLive) return
    val micNotice by MicNotice.text.collectAsState()
    val problem = streamStatusIsProblem(stream, micNotice)
    Card(
        colors = if (problem) {
            CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer,
            )
        } else {
            CardDefaults.cardColors()
        },
        modifier = modifier.fillMaxWidth(),
    ) {
        Text(streamNotificationText(stream, micNotice), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(12.dp))
    }
}
