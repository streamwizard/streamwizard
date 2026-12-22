package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.net.NetTest
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.setNetTest
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

/** Debug builds (SWIRL-493): the bad-connection test in the links plate and the Link details sheet. */
internal fun liveDebugSlotsForBuild(controller: StreamController): LiveDebugSlots? = LiveDebugSlots(
    linksPlateLine = { NetTestLine(controller) },
    linkDetailsGroup = { NetTestGroup(controller) },
)

/** "Test: 300 kbit/s" with an icon while a test runs; nothing at Normal. */
@Composable
private fun NetTestLine(controller: StreamController) {
    val text = controller.netTest.collectAsState().value.banner ?: return
    Row(
        Modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Filled.Warning, null, tint = SwTheme.colors.statusWarn, modifier = Modifier.size(14.dp))
        Text(text, color = SwTheme.colors.statusWarn, style = liveText(13, 700), maxLines = 1)
    }
}

/** While streaming: Normal, the rates and No signal, one tap each. */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
private fun NetTestGroup(controller: StreamController) {
    if (controller.state.collectAsState().value.phase != StreamPhase.STREAMING) return
    val test by controller.netTest.collectAsState()
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Test connection", color = SwTheme.colors.onScrim, style = liveText(16, 700))
        Text(
            "Debug: limits what this phone sends. No signal cuts only the stream, so the app asks for a new session; airplane mode is a real outage.",
            color = SwTheme.colors.mutedForeground,
            style = liveText(13, 500),
        )
        FlowRow(
            Modifier.selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            NetTest.entries.forEach { t -> TestChoice(t, t == test) { controller.setNetTest(t) } }
        }
    }
}

/** A radio choice drawn as a chip: TalkBack reads selected or not, the eye sees the check mark and fill. */
@Composable
private fun TestChoice(test: NetTest, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(Radius.md)
    val fg = if (selected) OnLight else SwTheme.colors.onScrim
    val look = if (selected) Modifier.background(SwTheme.colors.onScrim, shape) else Modifier.border(1.dp, MaterialTheme.colorScheme.outline, shape)
    Row(
        Modifier.heightIn(min = 48.dp).clip(shape).then(look)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (selected) Icon(Icons.Filled.Check, null, tint = fg, modifier = Modifier.size(16.dp))
        Text(test.label, color = fg, style = liveText(14, if (selected) 700 else 500))
    }
}
