package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.chat.ChatConnection
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.chat.ChatNotice
import com.streamwizard.irl.chat.ChatPart
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.NoticeKind
import com.streamwizard.irl.chat.WsSubscriber
import com.streamwizard.irl.chat.batched
import com.streamwizard.irl.chat.visibleLines
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.delay

/**
 * The built-in chat (SWIRL-64) on the live view, from [chat]'s feed, taken at most every 200 ms
 * (SWIRL-367). It scrolls in its panel; there is no full-chat popup. [locked]: the panel takes no touches.
 */
@Composable
internal fun LiveChat(
    chat: WsSubscriber,
    locked: Boolean,
    modifier: Modifier = Modifier,
    large: Boolean = false,
    settings: ChatSettings = ChatSettings(),
    onOpenSettings: (() -> Unit)? = null,
) {
    val lines by remember(chat) { chat.feed.lines.batched() }.collectAsState(remember(chat) { chat.feed.lines.value })
    val connection by chat.feed.connection.collectAsState()
    LiveChatPanel(lines, connection, locked, modifier, large, settings, onOpenSettings)
}

/** The chat panel's size, from the rail's chat button (SWIRL-371); opening Live anew starts at SMALL. */
enum class ChatSize {
    SMALL, LARGE, HIDDEN;

    fun next(): ChatSize = entries[(ordinal + 1) % entries.size]
}

/**
 * Every chat line of the feed (up to 200) in full, newest at the bottom, about 40 % of the screen
 * wide and as high as the lines need, up to a third of the screen; the status hint sits under the
 * list. A drag scrolls the chat ([ChatHistory]: follows at the newest, pauses when read back) and
 * nothing else: no tap-to-focus or pinch zoom through it. [locked] (touch lock): no scrolling; the
 * lock layer over the live view takes every touch, the camera gets none either, and TalkBack can only read it. Phone only, never in the stream. TalkBack reads each line on its own and scrolls the list; no click, no live region.
 * [settings] filter and draw the lines (SWIRL-433), at once for lines already shown; [onOpenSettings]: a gear at
 * the top end, beside the lines, opens the chat settings, not while [locked].
 */
@Composable
internal fun LiveChatPanel(
    lines: List<ChatLine>,
    connection: ChatConnection,
    locked: Boolean = false,
    modifier: Modifier = Modifier,
    /** Half the screen wide and high, about twice the lines (SWIRL-371). */
    large: Boolean = false,
    settings: ChatSettings = ChatSettings(),
    onOpenSettings: (() -> Unit)? = null,
) {
    // Keyed on the state: a new CONNECTING starts its own 10 s.
    var stale by remember(connection) { mutableStateOf(false) }
    LaunchedEffect(connection) {
        if (connection == ChatConnection.CONNECTING) {
            delay(CONNECTING_STALE_MS)
            stale = true
        }
    }
    val allHidden = remember(lines, settings) { lines.isNotEmpty() && visibleLines(lines, settings).isEmpty() }
    val hint = when (connection) {
        ChatConnection.OFFLINE -> "Chat offline: no network"
        ChatConnection.CONNECTING -> if (stale) "Chat unavailable. Retrying…" else "Connecting to chat…"
        // The panel (and its gear) stays when the settings hide every line.
        else -> if (allHidden) "Chat settings hide every line" else null
    }
    if (lines.isEmpty() && hint == null) return
    val screen = LocalConfiguration.current
    Box(
        modifier
            .fillMaxWidth(if (large) LARGE_CHAT_WIDTH_FRACTION else CHAT_WIDTH_FRACTION)
            .heightIn(min = 48.dp, max = (screen.screenHeightDp / if (large) 2 else 3).dp)
            .clip(RoundedCornerShape(Radius.lg))
            .background(SwTheme.colors.scrim)
            // Being hit keeps touches on the panel's edges from the camera below; locked, nothing is hit.
            .then(if (locked) Modifier else Modifier.pointerInput(Unit) {}),
        contentAlignment = Alignment.BottomStart,
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.Bottom) {
                // Bounded by the panel, not stretched to it: a few lines make a small panel.
                ChatHistory(
                    lines,
                    Modifier.weight(1f, fill = false),
                    locked = locked,
                    contentPadding = PaddingValues(start = 10.dp, end = 10.dp, top = 8.dp, bottom = if (hint == null) 8.dp else 2.dp),
                    settings = settings,
                )
                hint?.let { Text(it, Modifier.padding(start = 10.dp, end = 10.dp, bottom = 8.dp), color = SwTheme.colors.mutedForeground, style = liveText(12, 500)) }
            }
            // In its own column at the top end: it covers no text, and a drag on the lines always scrolls.
            if (onOpenSettings != null && !locked) {
                IconButton(onOpenSettings, Modifier.align(Alignment.Top)) {
                    Icon(Icons.Filled.Settings, contentDescription = "Chat settings", tint = SwTheme.colors.mutedForeground, modifier = Modifier.size(20.dp))
                }
            }
        }
    }
}

/**
 * The chatter's name colour, lightened toward white until it reads on the dark scrim (luminance at
 * least [MIN_NAME_LUMINANCE]), so it keeps its hue; no colour is [fallback].
 */
internal fun readableNameColor(rgb: Int?, fallback: Color): Color {
    var color = Color(0xFF000000.toInt() or (rgb ?: return fallback))
    while (color.luminance() < MIN_NAME_LUMINANCE) color = lerp(color, Color.White, 0.1f)
    return color
}

internal const val MIN_NAME_LUMINANCE = 0.45f
private const val CHAT_WIDTH_FRACTION = 0.4f
private const val LARGE_CHAT_WIDTH_FRACTION = 0.5f
private const val CONNECTING_STALE_MS = 10_000L

private val previewLines = listOf(
    ChatLine("1", ChatLineKind.MESSAGE, "u1", "Alice", 0x1E90FF, "hello from the stream!"),
    ChatLine("2", ChatLineKind.EVENT, "u2", "Bob", null, "Bob followed", emptyList(), notice = ChatNotice(NoticeKind.FOLLOW, "Bob followed")),
    ChatLine(
        "6", ChatLineKind.MESSAGE, "u6", "Frank", 0x22AA55, "same here", replyTo = "@Alice: hello from the stream!",
        sharedFrom = "OtherStreamer",
    ),
    ChatLine("3", ChatLineKind.MESSAGE, "u3", "Carol", 0x000080, "where are you walking today? the view looks great"),
    // The images do not load in the preview.
    ChatLine(
        "5", ChatLineKind.MESSAGE, "u5", "Erin", 0xFF7F50, "nice view Kappa KEKW",
        listOf(
            ChatPart.Text("nice view "),
            ChatPart.Emote("Kappa", "https://static-cdn.jtvnw.net/emoticons/v2/25/static/dark/2.0"),
            ChatPart.Text(" "),
            ChatPart.Emote("KEKW", "https://cdn.7tv.app/emote/example/2x.webp"),
        ),
    ),
    ChatLine(
        "4", ChatLineKind.EVENT, "u4", "Dave", null, "Dave subscribed at Tier 1. They've subscribed for 5 months! love it", listOf(ChatPart.Text("love it")),
        notice = ChatNotice(NoticeKind.RESUB, "Dave subscribed at Tier 1. They've subscribed for 5 months!", tier = "Tier 1", months = 5),
    ),
)

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LiveChatPreview() = StreamWizardTheme(darkTheme = true) {
    Box(Modifier.background(Color(0xFF8A9AA6)).padding(16.dp)) {
        LiveChatPanel(previewChat + previewLines, ChatConnection.CONNECTING, onOpenSettings = {})
    }
}
