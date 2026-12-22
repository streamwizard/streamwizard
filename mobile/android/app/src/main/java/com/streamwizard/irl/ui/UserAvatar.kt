package com.streamwizard.irl.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.SubcomposeAsyncImage

/** Twitch profile picture in a circle, like the web app. The first letter of [name] shows while it loads, or when there is no picture or it fails. */
@Composable
fun UserAvatar(name: String?, url: String?, size: Dp = 40.dp) {
    val letter: @Composable () -> Unit = {
        Text(name?.firstOrNull()?.uppercase() ?: "?", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
    Box(Modifier.size(size).clip(CircleShape).background(MaterialTheme.colorScheme.secondary), contentAlignment = Alignment.Center) {
        if (url == null) {
            letter()
        } else {
            SubcomposeAsyncImage(
                model = url,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(size),
                loading = { Box(Modifier.size(size), contentAlignment = Alignment.Center) { letter() } },
                error = { Box(Modifier.size(size), contentAlignment = Alignment.Center) { letter() } },
            )
        }
    }
}
