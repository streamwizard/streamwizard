package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import com.streamwizard.irl.ui.theme.BackTopBar
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.drop

/**
 * The in-app event log (SWIRL-126): oldest at the top. Follows the newest line while the user
 * is at the bottom; once they scroll up to read, it stays where they are (SWIRL-372).
 */
@Composable
fun EventLogScreen(lines: List<String>, onBack: () -> Unit, onShare: () -> Unit) {
    val list = rememberLazyListState()
    var follow by rememberSaveable { mutableStateOf(true) }
    // Decided when a scroll ends, so lines arriving in between don't count as "scrolled up".
    // Lines that came in during the scroll were not followed: catch up to the last one then.
    LaunchedEffect(list) {
        var countAtStart = Int.MAX_VALUE // unknown: a scroll too short to see start
        snapshotFlow { list.isScrollInProgress }.drop(1).collect { scrolling ->
            val info = list.layoutInfo
            if (scrolling) {
                countAtStart = info.totalItemsCount
                return@collect
            }
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            follow = followsAfterScroll(lastVisible, countAtStart, info.totalItemsCount)
            countAtStart = Int.MAX_VALUE
            val last = info.totalItemsCount - 1
            if (follow && lastVisible < last) list.snapTo(last)
        }
    }
    // Never during a drag or fling: that would snap the reader to the bottom (or throw mid-drag).
    LaunchedEffect(lines) {
        if (follow && !list.isScrollInProgress && lines.isNotEmpty()) list.snapTo(lines.lastIndex)
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Spacing.space2)) {
        BackTopBar("Event log", onBack) {
            IconButton(onClick = onShare, enabled = lines.isNotEmpty()) {
                Icon(Icons.Filled.Share, contentDescription = "Share log")
            }
        }
        if (lines.isEmpty()) Text("No events yet.", modifier = Modifier.padding(Spacing.space3))
        SelectionContainer {
            LazyColumn(state = list, modifier = Modifier.padding(horizontal = Spacing.space2)) {
                items(lines) { line -> Text(line, style = SwTheme.type.code) }
            }
        }
    }
}

/** Jumps to [index]; a user drag that starts at that moment cancels the jump without ending the caller. */
private suspend fun LazyListState.snapTo(index: Int) {
    try {
        scrollToItem(index)
    } catch (e: CancellationException) {
        currentCoroutineContext().ensureActive()
    }
}

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun EventLogScreenPreview() = StreamWizardTheme {
    EventLogScreen(listOf("12:00:01 stream started", "12:00:05 link wifi up"), onBack = {}, onShare = {})
}
