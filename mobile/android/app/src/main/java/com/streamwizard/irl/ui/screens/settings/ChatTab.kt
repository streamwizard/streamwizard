package com.streamwizard.irl.ui.screens.settings

import android.content.res.Configuration
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.ChatSide
import com.streamwizard.irl.chat.ChatTextSize
import com.streamwizard.irl.chat.OtherChannels
import com.streamwizard.irl.settings.ChatSettingsPrefs
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.roundToInt

/**
 * Settings > Chat (SWIRL-433): the chat switch and what the built-in chat shows; the live chat's gear
 * opens it too. Every control saves at once; the preview, pinned above the controls (beside them in
 * landscape), shows the result.
 */
@Composable
internal fun ChatTab(prefs: ChatSettingsPrefs, showChat: Boolean, onShowChat: (Boolean) -> Unit) {
    val settings by prefs.state.collectAsState()
    ChatTabContent(settings, prefs::update, prefs::reset, showChat, onShowChat)
}

@Composable
internal fun ChatTabContent(
    settings: ChatSettings,
    onChange: ((ChatSettings) -> ChatSettings) -> Unit,
    onReset: () -> Unit,
    showChat: Boolean,
    onShowChat: (Boolean) -> Unit,
) {
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    // Scrolled cards fade out below the preview instead of ending flush against it.
    val controls = Modifier.padding(top = Spacing.space1).fadeTop().verticalScroll(rememberScrollState())
        .padding(start = Spacing.space4, end = Spacing.space4, top = Spacing.space3, bottom = Spacing.space4)
    val controlsContent: @Composable (Modifier) -> Unit = { Controls(settings, onChange, onReset, showChat, onShowChat, it) }
    if (landscape) {
        Row(Modifier.fillMaxSize().padding(top = Spacing.space4)) {
            ChatPreview(settings, Modifier.weight(1f).fillMaxHeight().padding(start = Spacing.space4, bottom = Spacing.space4))
            controlsContent(Modifier.weight(1f).then(controls))
        }
    } else {
        Column(Modifier.fillMaxSize().padding(top = Spacing.space4)) {
            ChatPreview(settings, Modifier.fillMaxWidth().height(PREVIEW_HEIGHT).padding(horizontal = Spacing.space4))
            controlsContent(Modifier.weight(1f).then(controls))
        }
    }
}

@Composable
private fun Controls(
    settings: ChatSettings,
    onChange: ((ChatSettings) -> ChatSettings) -> Unit,
    onReset: () -> Unit,
    showChat: Boolean,
    onShowChat: (Boolean) -> Unit,
    modifier: Modifier,
) {
    var confirmReset by rememberSaveable { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
        // Here, not on the live rail: the rail has no room left on a 384 dp high phone (LiveRailFitTest).
        SettingsGroup("Chat", footer = "Only while the camera view is open, never in the stream. Uses mobile data.") {
            SettingsSwitchRow("Show chat", showChat, onShowChat, supporting = "Twitch chat, follows, subs, cheers and raids on the camera view.")
        }
        SettingsGroup("Text size") { TextSizeRow(settings.textSize) { t -> onChange { it.copy(textSize = t) } } }
        SettingsGroup("Position", footer = "Right puts the chat beside the control buttons.") {
            SettingsChoiceRow("Chat side", ChatSide.entries, settings.side, { it.label }, { c -> onChange { it.copy(side = c) } })
        }
        ToggleGroup("Show", SHOW, settings, onChange)
        ToggleGroup("Events in chat", EVENTS, settings, onChange)
        ToggleGroup("Highlight", HIGHLIGHT, settings, onChange)
        BotsGroup(settings, onChange)
        SettingsGroup("Shared chat", footer = "When your chat is shared with other channels in a Shared Chat session.") {
            SettingsChoiceRow(
                "Messages from",
                OtherChannels.entries,
                settings.otherChannels,
                { it.label },
                { c -> onChange { it.copy(otherChannels = c) } },
            )
            for (t in SHARED) {
                SettingsDivider()
                ToggleRow(t, settings, onChange)
            }
        }
        SettingsGroup("Reset") {
            SettingsActionRow("Reset to default", { confirmReset = true }, supporting = "Every chat setting back to how it started.", chevron = false)
        }
        Spacer(Modifier.size(Spacing.space4))
    }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset chat settings?") },
            text = { Text("Text size, what the chat shows and your bot names go back to the defaults.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmReset = false
                    onReset()
                }) { Text("Reset") }
            },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Cancel") } },
        )
    }
}

/** Four stops; the current size's name on the right and the four names under the slider. */
@Composable
private fun TextSizeRow(size: ChatTextSize, onSize: (ChatTextSize) -> Unit) {
    val sizes = ChatTextSize.entries
    SettingsSliderRow(
        "Text size",
        size.label,
        size.ordinal,
        max = sizes.lastIndex,
        onChange = { v -> sizes[v.roundToInt()].let { if (it != size) onSize(it) } },
        onDone = {},
        steps = sizes.size - 2,
    )
    // The slider already tells TalkBack the size.
    Row(
        Modifier.fillMaxWidth().padding(start = Spacing.space4, end = Spacing.space4, bottom = Spacing.space3).clearAndSetSemantics {},
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        for (s in sizes) Text(s.label, style = MaterialTheme.typography.labelSmall, color = SwTheme.colors.mutedForeground)
    }
}

/** One switch: [get] reads it, [set] writes it; [offBecause] non-null greys it out and says why. */
private class Toggle(
    val title: String,
    val supporting: String?,
    val get: ChatSettings.() -> Boolean,
    val set: ChatSettings.(Boolean) -> ChatSettings,
    val offBecause: ChatSettings.() -> String? = { null },
)

@Composable
private fun ToggleRow(t: Toggle, settings: ChatSettings, onChange: ((ChatSettings) -> ChatSettings) -> Unit) {
    val why = settings.(t.offBecause)()
    SettingsSwitchRow(t.title, settings.(t.get)(), { v -> onChange { it.(t.set)(v) } }, t.supporting, enabled = why == null, reason = why)
}

@Composable
private fun ToggleGroup(title: String, toggles: List<Toggle>, settings: ChatSettings, onChange: ((ChatSettings) -> ChatSettings) -> Unit) = SettingsGroup(title) {
    toggles.forEachIndexed { i, t ->
        if (i > 0) SettingsDivider()
        ToggleRow(t, settings, onChange)
    }
}

/** Hide bots, the default names, the names the streamer adds (each with a remove button), then Hide !commands. */
@Composable
private fun BotsGroup(settings: ChatSettings, onChange: ((ChatSettings) -> ChatSettings) -> Unit) = SettingsGroup("Bots") {
    SettingsSwitchRow(
        "Hide bots",
        settings.hideBots,
        { v -> onChange { it.copy(hideBots = v) } },
        supporting = "${ChatSettings.DEFAULT_BOTS.joinToString(", ")} and the names you add.",
    )
    for (name in settings.extraBots) {
        SettingsDivider()
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = Spacing.space4, end = Spacing.space2), verticalAlignment = Alignment.CenterVertically) {
            Text(name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            IconButton(onClick = { onChange { it.copy(extraBots = it.extraBots - name) } }) {
                Icon(Icons.Filled.Close, contentDescription = "Remove $name")
            }
        }
    }
    SettingsDivider()
    var text by rememberSaveable { mutableStateOf("") }
    val name = botName(text)
    val add = {
        if (name != null) {
            onChange { s -> if (s.extraBots.any { it.equals(name, ignoreCase = true) }) s else s.copy(extraBots = s.extraBots + name) }
            text = ""
        }
    }
    Row(RowPadding.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(BOT_NAME_MAX + 1) },
            label = { Text("Add a bot name") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { add() }),
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(Spacing.space2))
        OutlinedButton(onClick = add, enabled = name != null, modifier = Modifier.heightIn(min = Spacing.space12)) { Text("Add") }
    }
    SettingsDivider()
    SettingsSwitchRow("Hide !commands", settings.hideCommands, { v -> onChange { it.copy(hideCommands = v) } }, supporting = "Messages that start with !")
}

/** A typed bot name without spaces or a leading "@", null when empty (Twitch names have no spaces, at most 25 characters). */
internal fun botName(text: String): String? = text.trim().removePrefix("@").trim().take(BOT_NAME_MAX).takeIf { it.isNotEmpty() && it.none(Char::isWhitespace) }

private const val BOT_NAME_MAX = 25
private val PREVIEW_HEIGHT = 260.dp

/** Scrolled cards fade out over the top [Spacing.space3] (empty at rest) instead of a hard cut under the preview. */
private fun Modifier.fadeTop() = graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
    drawContent()
    drawRect(Brush.verticalGradient(0f to Color.Transparent, Spacing.space3.toPx() / size.height to Color.Black), blendMode = BlendMode.DstIn)
}

private val SHOW = listOf(
    Toggle("Badges", null, { badges }, { copy(badges = it) }),
    Toggle("Profile pictures", null, { avatars }, { copy(avatars = it) }),
    Toggle("Animated emotes", "Off: emotes stand still.", { animatedEmotes }, { copy(animatedEmotes = it) }),
    Toggle("GIFs", "Off: the GIF's description instead.", { gifs }, { copy(gifs = it) }),
    Toggle("7TV, BTTV and FFZ emotes", "Off: the emote's name as text.", { thirdPartyEmotes }, { copy(thirdPartyEmotes = it) }),
)

private val EVENTS = listOf(
    Toggle("Follows", null, { follows }, { copy(follows = it) }),
    Toggle("Subs", "New subs, resubs and upgrades.", { subs }, { copy(subs = it) }),
    Toggle("Gift subs", "Gift subs, community gifts and pay it forward.", { gifts }, { copy(gifts = it) }),
    Toggle("Raids", null, { raids }, { copy(raids = it) }),
    Toggle("Cheers", null, { cheers }, { copy(cheers = it) }),
    Toggle("Announcements", null, { announcements }, { copy(announcements = it) }),
)

private val HIGHLIGHT = listOf(
    Toggle("Mentions of you", "Tag and bar on messages that @ you.", { mentions }, { copy(mentions = it) }),
)

private val onlyMine: ChatSettings.() -> String? = { if (otherChannels == OtherChannels.ONLY_MINE) "Only with messages from all channels." else null }

private val SHARED = listOf(
    Toggle("Channel tag", "⇄ and the channel's name on its messages.", { channelTag }, { copy(channelTag = it) }, onlyMine),
    // Without the tag, fainter text would be the only sign of another channel.
    Toggle("Dim other channels", "Their messages fainter, with the channel tag.", { dimOtherChannels }, { copy(dimOtherChannels = it) }) {
        onlyMine() ?: if (!channelTag) "Only with the channel tag on." else null
    },
    Toggle("Other channels' events", "Their subs, raids and other events.", { otherChannelEvents }, { copy(otherChannelEvents = it) }, onlyMine),
)

@Preview(name = "Chat tab, portrait", widthDp = 412, heightDp = 915)
@Composable
private fun ChatTabPortraitPreview() = StreamWizardTheme(darkTheme = true) {
    ChatTabContent(ChatSettings(extraBots = listOf("SoundAlerts")), {}, {}, true, {})
}

@Preview(name = "Chat tab, landscape, large text", widthDp = 915, heightDp = 412)
@Composable
private fun ChatTabLandscapePreview() = StreamWizardTheme(darkTheme = false) {
    ChatTabContent(ChatSettings(textSize = ChatTextSize.LARGE, dimOtherChannels = true), {}, {}, true, {})
}
