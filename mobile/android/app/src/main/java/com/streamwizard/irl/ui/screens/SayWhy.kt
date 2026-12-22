package com.streamwizard.irl.ui.screens

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription

/** TalkBack's label for a greyed control's tap (SWIRL-371/378). */
const val SAY_WHY = "Say why"

/** TalkBack's state for a greyed control that says why on a tap (SWIRL-378). */
const val NOT_AVAILABLE = "Not available"

/** Where a greyed control's reason goes (Settings: its snackbar, SWIRL-378); null: a toast. */
val LocalSayWhy = compositionLocalOf<((String) -> Unit)?> { null }

/** Says a reason: [LocalSayWhy], or a short toast where nothing provides it (the live audio panel). */
@Composable
fun rememberSayWhy(): (String) -> Unit {
    val context = LocalContext.current
    val toast = remember(context) { { text: String -> Toast.makeText(context, text, Toast.LENGTH_SHORT).show() } }
    return LocalSayWhy.current ?: toast
}

/**
 * A greyed control stays tappable (SWIRL-378): a tap, or TalkBack's [SAY_WHY], calls [say] with
 * [reason]. Replaces the control's own click; TalkBack reads [NOT_AVAILABLE] for the state.
 */
fun Modifier.sayWhy(reason: String, say: (String) -> Unit): Modifier =
    clickable(role = Role.Button, onClickLabel = SAY_WHY) { say(reason) }.semantics { stateDescription = NOT_AVAILABLE }

/**
 * For a control that cannot take [sayWhy] itself (chips, text fields, sliders): with a [reason]
 * a see-through cover over [content] takes the taps and says it. TalkBack then hears one node,
 * "[label], [reason]"; the greyed control under it is hidden from it.
 */
@Composable
fun SayWhyBox(reason: String?, label: String, modifier: Modifier = Modifier, say: (String) -> Unit = rememberSayWhy(), content: @Composable () -> Unit) {
    Box(modifier) {
        Box(if (reason != null) Modifier.clearAndSetSemantics {} else Modifier) { content() }
        if (reason != null) Box(Modifier.matchParentSize().sayWhy(reason, say).semantics { contentDescription = "$label, $reason" })
    }
}
