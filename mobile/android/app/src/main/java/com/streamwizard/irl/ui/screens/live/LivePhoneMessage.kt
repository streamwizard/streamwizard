package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import com.streamwizard.irl.phone.PhoneMessages
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.ScrimPlate
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * What a workflow tells the streamer, big, a little above the middle of the live view. Also behind
 * the touch lock and on the dark screen: it is there to be seen. A tap closes it, not while [locked].
 */
@Composable
internal fun BoxScope.LivePhoneMessage(messages: PhoneMessages, locked: Boolean) {
    LifecycleStartEffect(messages) {
        messages.liveShown = true
        onStopOrDispose { messages.liveShown = false }
    }
    val message by messages.current.collectAsState()
    val text = message?.text ?: return
    ScrimPlate(
        Modifier
            .align(BiasAlignment(0f, -0.25f))
            // Clear of the rail on the right, and as much on the left so it stays in the middle.
            .padding(horizontal = 96.dp)
            .fillMaxWidth()
            .wrapContentWidth()
            .widthIn(max = 560.dp)
            .clip(RoundedCornerShape(Radius.lg))
            .then(if (locked) Modifier else Modifier.clickable(onClickLabel = "Close", onClick = messages::dismiss))
            .semantics { liveRegion = LiveRegionMode.Assertive },
    ) {
        Text(text, color = SwTheme.colors.onScrim, style = liveText(messageSize(text), 700), textAlign = TextAlign.Center, maxLines = 7, overflow = TextOverflow.Ellipsis)
    }
}

/** Big for a glance, smaller when there is more to read. */
internal fun messageSize(text: String): Int = when {
    text.length <= 60 -> 30
    text.length <= 160 -> 22
    else -> 16
}
