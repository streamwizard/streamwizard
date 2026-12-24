package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.streamwizard.irl.stream.EventLog
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * On Home at the first start after the app went away during a stream (SW-876): the phone closed
 * it, it crashed, or the phone went off. The app can't tell which. Nothing otherwise.
 */
@Composable
internal fun CutOffNotice(log: EventLog, onOpenBatteryHelp: () -> Unit) {
    val cutOff by log.lastStreamCutOff.collectAsState()
    if (!cutOff) return
    LaunchedEffect(log) { log.cutOffShown() }
    Column(
        Modifier.fillMaxWidth().padding(bottom = Spacing.space6)
            .background(SwTheme.colors.statusWarn.copy(alpha = 0.15f), RoundedCornerShape(Radius.lg))
            .padding(start = Spacing.space4, end = Spacing.space4, top = Spacing.space3),
    ) {
        Text("Your last stream was cut off", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        Text(
            "The app stopped while you were live. Some phones close apps to save battery. Battery help shows how to prevent that.",
            fontSize = 14.sp,
            color = SwTheme.colors.mutedForeground,
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
            val target = Modifier.heightIn(min = Spacing.space12)
            TextButton(onClick = onOpenBatteryHelp, modifier = target) { Text("Battery help") }
            TextButton(onClick = log::dismissCutOff, modifier = target) { Text("OK") }
        }
    }
}
