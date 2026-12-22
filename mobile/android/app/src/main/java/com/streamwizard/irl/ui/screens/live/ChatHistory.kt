package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.chat.ChatNotice
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.NoticeKind
import com.streamwizard.irl.chat.visibleLines
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * All [lines] in full, newest at the bottom, as high as they need up to the height it gets. At the
 * newest line the list follows new lines; a scroll that ends elsewhere stops that, pauses the list
 * (as on Twitch: what is on screen stays put) and shows "New messages", which jumps back to the live
 * list and follows again. The button shows whenever the list is paused, new lines or not. A pause
 * with no scroll for [AUTO_FOLLOW_MS] follows again by itself (SWIRL-385): a nudge must not freeze it.
 * [locked] (touch lock): the newest lines, takes no touches, and follows again after unlock.
 * [settings] (SWIRL-433): which lines show and how. Filtered here, after the pause, so a changed switch also
 * changes a paused list at once.
 */
@Composable
internal fun ChatHistory(
    lines: List<ChatLine>,
    modifier: Modifier = Modifier,
    locked: Boolean = false,
    contentPadding: PaddingValues = PaddingValues(0.dp),
    settings: ChatSettings = ChatSettings(),
) {
    val list = rememberLazyListState()
    var following by remember { mutableStateOf(true) }
    // Deletes and bans during a pause reach the list only when it follows again.
    val paused = remember { PausedLines(lines) }
    if (following) paused.lines = lines
    // Reversed, newest first: index 0 sits at the bottom, and a jump to it shows the end of a long message.
    val newestFirst = remember(paused.lines, settings) { visibleLines(paused.lines, settings).asReversed() }
    val shown by rememberUpdatedState(newestFirst)
    val scope = rememberCoroutineScope()
    LaunchedEffect(list) {
        var startNewest: String? = null
        snapshotFlow { list.isScrollInProgress }.collect { scrolling ->
            if (scrolling) {
                startNewest = shown.firstOrNull()?.id
                return@collect
            }
            // New lines wait while a finger is on the list; the line that was newest when it touched has moved up by them.
            val startIndex = shown.indexOfFirst { it.id == startNewest }
            following = followsAfterScroll(
                following, startIndex, list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset, atNewest = !list.canScrollBackward,
            )
            if (following && list.canScrollBackward) list.scrollToItem(0)
        }
    }
    LaunchedEffect(locked) {
        if (locked) {
            following = true
            // No wait for a layout: the list is not shown while locked, and unlocks at the newest line.
            list.requestScrollToItem(0)
        }
    }
    LaunchedEffect(following) {
        if (following) return@LaunchedEffect
        // A scroll cancels the minute and its end starts it again, so a finger still on a scroll is never pulled away.
        snapshotFlow { list.isScrollInProgress }.collectLatest { scrolling ->
            if (scrolling) return@collectLatest
            delay(AUTO_FOLLOW_MS)
            list.scrollToItem(0)
            following = true
        }
    }
    // Explicit: the list keeps the line on screen in place by key, so a new line would land out of sight.
    LaunchedEffect(newestFirst.firstOrNull()?.id) {
        if (following && !locked && !list.isScrollInProgress) list.scrollToItem(0)
    }
    if (locked) {
        // A lazy list is hit even when it cannot scroll, which keeps taps and pinches from the camera.
        LockedLines(remember(lines, settings) { visibleLines(lines, settings) }, settings, modifier.clipToBounds().padding(contentPadding).semantics { contentDescription = "Chat messages" })
        return
    }
    Box(modifier) {
        LazyColumn(
            // Not fillMaxSize: a few lines make a small list.
            Modifier.fillMaxWidth().semantics { contentDescription = "Chat messages" },
            state = list,
            contentPadding = contentPadding,
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(LINE_GAP),
        ) {
            items(newestFirst, key = { it.id }) { ChatLineText(it, settings = settings) }
        }
        if (!following) {
            Button(
                onClick = {
                    following = true
                    scope.launch { list.scrollToItem(0) }
                },
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 4.dp).semantics { contentDescription = "Jump to new messages" },
                // A small pill for the small panel; the button keeps its 48 dp touch target.
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp),
            ) { Text("New messages ↓", style = liveText(12, 600)) }
        }
    }
}

/**
 * Locked: the newest lines that fit, pinned to the bottom, the oldest cut off at the top. Only those
 * lines are composed (SWIRL-432): lines above the panel load and animate no images.
 */
@Composable
private fun LockedLines(lines: List<ChatLine>, settings: ChatSettings, modifier: Modifier) = SubcomposeLayout(modifier) { c ->
    val free = c.copy(minHeight = 0, maxHeight = Constraints.Infinity)
    val gap = LINE_GAP.roundToPx()
    val placed = mutableListOf<Placeable>()
    var height = -gap
    // LOCKED_LINES caps it when the height is unbounded.
    for (line in lines.asReversed()) {
        if (height >= c.maxHeight || placed.size == LOCKED_LINES) break
        for (m in subcompose(line.id) { ChatLineText(line, settings = settings) }) {
            val p = m.measure(free)
            placed += p
            height += gap + p.height
        }
    }
    val h = height.coerceAtLeast(0).coerceIn(c.minHeight, c.maxHeight)
    val w = (placed.maxOfOrNull { it.width } ?: 0).coerceIn(c.minWidth, c.maxWidth)
    layout(w, h) {
        var y = h
        for (p in placed) {
            y -= p.height
            p.place(0, y)
            y -= gap
        }
    }
}

private val LINE_GAP = 2.dp
private const val LOCKED_LINES = 30
private const val AUTO_FOLLOW_MS = 60_000L

/** The lines the history shows: a plain field, written only while following, so a pause keeps the last ones. */
private class PausedLines(var lines: List<ChatLine>)

/**
 * After a scroll ends: whether the history follows new lines. At the newest line it does. A list that
 * followed keeps doing so when it ended no higher than where it started: below the line that was
 * newest then ([startIndex]: where that line is now, -1 if gone), or at that line's bottom ([offset] 0:
 * none of it hidden below), so lines that came meanwhile do not stop it. Anywhere up inside a line
 * taller than the list is reading back, and pauses.
 */
internal fun followsAfterScroll(following: Boolean, startIndex: Int, firstVisible: Int, offset: Int, atNewest: Boolean) =
    atNewest || (following && startIndex >= 0 && (firstVisible < startIndex || (firstVisible == startIndex && offset == 0)))

private val previewNames = listOf("Alice", "xX_TheLongestUsernameEver_Xx", "Bob", "nightowl_streams_daily", "Carol")
private val previewColors = listOf(0x0000FF, 0x000080, 0x8B0000, null, 0x1E90FF, 0xFF7F50, null)
private const val PREVIEW_LONG = "this is a very long message that keeps going about the walk, the weather, the food, the city " +
    "and everything else a chatter could possibly want to say in one go, then repeats itself to make sure it is well over " +
    "three hundred characters long so the panel has to show it in full and the streamer can scroll past it"

/** 200 fake lines: mixed lengths (some over 300 characters), long names, events, dark and missing name colours. Built on first use (previews only). */
internal val previewChat by lazy { previewChatLines() }

private fun previewChatLines() = List(200) { i ->
    val name = previewNames[i % previewNames.size]
    when {
        i % 13 == 0 -> "$name subscribed at Tier 1. They've subscribed for ${i / 13 + 1} months!".let {
            ChatLine("p$i", ChatLineKind.EVENT, "u$i", name, null, it, emptyList(), notice = ChatNotice(NoticeKind.RESUB, it, "Tier 1", i / 13 + 1L))
        }
        i % 7 == 0 -> ChatLine("p$i", ChatLineKind.MESSAGE, "u$i", name, previewColors[i % previewColors.size], PREVIEW_LONG)
        else -> ChatLine("p$i", ChatLineKind.MESSAGE, "u$i", name, previewColors[i % previewColors.size], "message $i " + "lol ".repeat(i % 9))
    }
}
