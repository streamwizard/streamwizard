package com.streamwizard.irl.ui.screens.live

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.streamwizard.irl.media.gl.FLASH_MS
import com.streamwizard.irl.media.gl.FLASH_PEAK
import com.streamwizard.irl.phone.PhotoCountdown

/** The seconds before a workflow's photo of the stream, in the middle of the live view; takes no touches. */
@Composable
internal fun BoxScope.LivePhotoCountdown(countdown: PhotoCountdown) {
    Box(
        Modifier
            .align(Alignment.Center)
            .size(168.dp)
            .background(Color.Black.copy(alpha = 0.6f), CircleShape)
            .clearAndSetSemantics {
                liveRegion = LiveRegionMode.Assertive
                contentDescription = "Photo in ${countdown.seconds}"
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            Text("Photo in", color = Color.White, fontSize = 16.sp)
            Text("${countdown.seconds}", color = Color.White, fontSize = 72.sp, lineHeight = 76.sp, fontWeight = FontWeight.Bold)
        }
    }
}

/** One white flash over the live view each time [taken] goes up; none for photos from before it opened. Takes no touches. */
@Composable
internal fun BoxScope.LivePhotoFlash(taken: Int) {
    val before = remember { taken }
    val white = remember { Animatable(0f) }
    LaunchedEffect(taken) {
        if (taken == before) return@LaunchedEffect
        white.snapTo(FLASH_PEAK)
        white.animateTo(0f, tween(FLASH_MS))
    }
    Box(Modifier.matchParentSize().drawBehind { if (white.value > 0f) drawRect(Color.White, alpha = white.value) })
}
