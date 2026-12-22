package com.streamwizard.irl.ui.screens.settings

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme

/**
 * The portrait tab row: equal tabs, all on screen (the scrolling row hid Overlays and Account,
 * SWIRL-368), while every label fits its tab whole. A label that does not (a large font, SWIRL-491's
 * seventh tab) makes it a scrolling row of whole labels instead of cut ones.
 */
@Composable
internal fun SettingsTabRow(tab: SettingsTab, onTab: (SettingsTab) -> Unit) {
    val style = MaterialTheme.typography.labelMedium
    val measurer = rememberTextMeasurer()
    BoxWithConstraints {
        val each = constraints.maxWidth / SettingsTab.entries.size
        val fits = SettingsTab.entries.all { measurer.measure(it.label, style).size.width <= each }
        val tabs: @Composable () -> Unit = {
            for (t in SettingsTab.entries) {
                // The content slot, not text/icon: those pad the label 16 dp a side, too much for equal tabs.
                Tab(
                    selected = t == tab,
                    onClick = { onTab(t) },
                    unselectedContentColor = SwTheme.colors.mutedForeground,
                    modifier = Modifier.heightIn(min = 64.dp),
                ) {
                    Icon(t.icon(), contentDescription = null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.size(Spacing.space1))
                    Text(t.label, style = style, maxLines = 1, modifier = if (fits) Modifier else Modifier.padding(horizontal = Spacing.space3))
                }
            }
        }
        val divider = @Composable { HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant) }
        if (fits) {
            TabRow(selectedTabIndex = tab.ordinal, containerColor = MaterialTheme.colorScheme.background, divider = divider, tabs = tabs)
        } else {
            ScrollableTabRow(selectedTabIndex = tab.ordinal, containerColor = MaterialTheme.colorScheme.background, edgePadding = 0.dp, divider = divider, tabs = tabs)
        }
    }
}
