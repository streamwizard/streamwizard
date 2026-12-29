package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.ui.theme.SwTheme
import com.streamwizard.irl.workflows.PressState
import com.streamwizard.irl.workflows.WorkflowButton
import com.streamwizard.irl.workflows.WorkflowButtons
import kotlinx.coroutines.launch

// The colors of packages/workflows/src/catalog/button.ts; button.test.ts there checks them and DeckIcons.kt.
private val DECK_COLORS = mapOf(
    "purple" to Color(0xFF6D3BD6),
    "blue" to Color(0xFF1D5FBF),
    "green" to Color(0xFF1B7A43),
    "orange" to Color(0xFFB4510A),
    "red" to Color(0xFFB3261E),
    "pink" to Color(0xFFA8296B),
    "gray" to Color(0xFF4A4F55),
)

/** The streamer's own workflow buttons, on top in the drawer, and the heading of the phone's tools under them. Nothing when signed out or on a server without them. */
@Composable
internal fun WorkflowTiles(workflows: WorkflowButtons, say: (String) -> Unit) {
    val view by workflows.view.collectAsState()
    val scope = rememberCoroutineScope()
    if (!view.available) return
    Column(Modifier.fillMaxWidth().padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        DrawerHeading("My workflows")
        val buttons = view.buttons
        when {
            !buttons.isNullOrEmpty() -> DrawerButtons(buttons.map { it.tile(view.presses[it.id]) { workflows.press(it, say) } }, say)
            buttons != null -> Note("No buttons yet. On the website, make a workflow that starts with \"I press a button\".")
            view.loadFailed -> {
                Note("Could not load your buttons.")
                TextButton(onClick = { scope.launch { workflows.load() } }) { Text("Try again") }
            }
            else -> Note("Loading your buttons…")
        }
    }
    DrawerHeading("My phone", Modifier.padding(bottom = 8.dp))
}

@Composable
private fun WorkflowButton.tile(press: PressState?, onClick: () -> Unit) = DrawerButton(
    label = name,
    icon = ImageVector.vectorResource(DECK_ICONS[icon] ?: R.drawable.ic_deck_zap),
    description = "Start $name",
    color = DECK_COLORS[color] ?: DECK_COLORS.getValue("purple"),
    press = press,
    onClick = onClick,
)

@Composable
private fun DrawerHeading(text: String, modifier: Modifier = Modifier) =
    Text(text, color = SwTheme.colors.onScrim.copy(alpha = 0.7f), style = liveText(13, 600), modifier = modifier.semantics { heading() })

@Composable
private fun Note(text: String) = Text(text, color = SwTheme.colors.onScrim, style = liveText(14, 500))
