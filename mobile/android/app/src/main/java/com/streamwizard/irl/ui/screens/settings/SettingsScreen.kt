package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.net.relay.RelayFinder
import com.streamwizard.irl.overlay.overlayWebDebugging
import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsIgnoringVisibility
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.streamwizard.irl.R
import com.streamwizard.irl.settings.ChatSettingsPrefs
import com.streamwizard.irl.stream.PhoneRecording
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.auth.AccountUser
import com.streamwizard.irl.overlay.clearOverlayWebData
import com.streamwizard.irl.ui.screens.LocalSayWhy
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.flow.collectLatest

/** Few tabs so all fit a 360 dp phone in portrait (SWIRL-368): the Screen tab's rows went to Video. Switcher: SWIRL-491. */
enum class SettingsTab(val label: String) { VIDEO("Video"), AUDIO("Audio"), NETWORK("Network"), CHAT("Chat"), OVERLAYS("Overlays"), SWITCHER("Switcher"), ACCOUNT("Account") }

@Composable
internal fun SettingsTab.icon(): Painter = when (this) {
    SettingsTab.VIDEO -> painterResource(R.drawable.ic_videocam)
    SettingsTab.AUDIO -> painterResource(R.drawable.ic_live_mic)
    SettingsTab.NETWORK -> painterResource(R.drawable.ic_wifi)
    SettingsTab.CHAT -> painterResource(R.drawable.ic_live_chat)
    SettingsTab.OVERLAYS -> painterResource(R.drawable.ic_layers)
    SettingsTab.SWITCHER -> painterResource(R.drawable.ic_switcher)
    SettingsTab.ACCOUNT -> rememberVectorPainter(Icons.Filled.Person)
}

/**
 * Settings (SWIRL-298): side nav in landscape, tabs in portrait. Every setting goes through
 * [SettingsViewModel].
 */
@Composable
fun SettingsScreen(
    state: SettingsState,
    vm: SettingsViewModel,
    user: AccountUser?,
    actions: AccountActions,
    onBack: () -> Unit,
    /** Picture-in-picture (SWIRL-347); null: no section. */
    pip: PipControl? = null,
    /** The tab it opens on (the live view's "Add stream key" opens Network, SWIRL-371; the chat's gear opens Chat). */
    startTab: SettingsTab = SettingsTab.VIDEO,
    /** What the built-in chat shows (SWIRL-433), set on the Chat tab. */
    chatPrefs: ChatSettingsPrefs,
    /** The relay phone (SWIRL-72) on the Network tab; null: no section. */
    relay: RelayFinder? = null,
    onOpenRelayMode: () -> Unit = {},
    /** The privacy button's Cloud OBS scene (SWIRL-51); null: no group. */
    privacyScene: PrivacySceneSettings? = null,
    /** The auto switcher's place and frozen time (SWIRL-491); null: the tab says it is not available. */
    switcher: AutoSwitcher? = null,
) {
    val appContext = LocalContext.current.applicationContext
    // Back from another screen (stream test, live view): it may have changed the link limits, the mic
    // delay or the mic choice; a mic or Ethernet adapter may have been plugged in.
    LifecycleResumeEffect(vm) {
        vm.refresh(PhoneFacts.read(appContext))
        onPauseOrDispose {}
    }
    val snackbar = remember { SnackbarHostState() }
    // collectLatest: a new note replaces the one on screen (cancelling showSnackbar dismisses it).
    // shortcut: a newer note or a rotation drops a pending Undo; queue undoable notes if users miss it.
    LaunchedEffect(vm) {
        vm.messages.flow.collectLatest { m ->
            val result = snackbar.showSnackbar(m.text, m.actionLabel, duration = if (m.action != null) SnackbarDuration.Long else SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed) m.action?.invoke()
        }
    }
    // A tap on a greyed control says why in the snackbar (SWIRL-378).
    val sayWhy = remember(vm) { { text: String -> vm.messages.show(text) } }
    // Opaque: the window background lets the live view's SurfaceView show through until its surface is gone (SWIRL-398).
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        SettingsShell(
            landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE,
            onBack = onBack,
            startTab = startTab,
        ) { tab ->
            CompositionLocalProvider(LocalSayWhy provides sayWhy) { TabContent(tab, state, vm, user, actions, pip, chatPrefs, relay, onOpenRelayMode, privacyScene, switcher) }
        }
        // Includes the keyboard: the note stays above it.
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(settingsInsets))
    }
}

/**
 * safeDrawing, but with the bars' size while they are hidden: the live view hides them and shows them
 * again as settings opens, and the live insets moved the whole screen as the bars came in (SWIRL-399).
 */
@OptIn(ExperimentalLayoutApi::class)
internal val settingsInsets: WindowInsets
    @Composable get() = WindowInsets.systemBarsIgnoringVisibility.union(WindowInsets.displayCutout).union(WindowInsets.ime)

/** The title bar and tabs (side nav in landscape) around [content]; holds the open tab. */
@Composable
internal fun SettingsShell(landscape: Boolean, onBack: () -> Unit, startTab: SettingsTab = SettingsTab.VIDEO, content: @Composable (SettingsTab) -> Unit) {
    var tab by rememberSaveable { mutableStateOf(startTab) }
    // One scroll state per tab: a new tab starts at the top.
    val body: @Composable () -> Unit = { key(tab) { content(tab) } }
    if (landscape) LandscapeLayout(tab, { tab = it }, onBack, body) else PortraitLayout(tab, { tab = it }, onBack, body)
}

internal val SettingsTabMaxWidth = 640.dp

/** One tab's scrolling column, centred and at most 640 dp wide on tablets and in landscape. */
@Composable
internal fun SettingsTabColumn(streamRunning: Boolean, content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Spacing.space4),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = SettingsTabMaxWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Spacing.space6)) {
            if (streamRunning) LiveBanner()
            content()
        }
        Spacer(Modifier.size(Spacing.space8))
    }
}

@Composable
private fun TabContent(
    tab: SettingsTab,
    state: SettingsState,
    vm: SettingsViewModel,
    user: AccountUser?,
    actions: AccountActions,
    pip: PipControl?,
    chatPrefs: ChatSettingsPrefs,
    relay: RelayFinder?,
    onOpenRelayMode: () -> Unit,
    privacyScene: PrivacySceneSettings?,
    switcher: AutoSwitcher?,
) {
    // Its own layout: the preview stays pinned above the scrolling controls.
    if (tab == SettingsTab.CHAT) return ChatTab(chatPrefs, state.liveView.chat) { v -> vm.updateLiveView { it.copy(chat = v) } }
    // Its own layout too: what a save did stays in view below the scrolling controls.
    if (tab == SettingsTab.SWITCHER && switcher != null) return SwitcherTab(switcher, state.streamRunning)
    SettingsTabColumn(state.streamRunning) {
        when (tab) {
            SettingsTab.VIDEO -> {
                VideoTab(state, vm::setMaxBitrate, vm::setStartLens, vm::setStabilisation)
                privacyScene?.let { PrivacySceneGroup(it) }
                SettingsAdvanced("Exact bitrate, resolution, camera image, picture-in-picture, recording and screen.") {
                    VideoAdvanced(state, vm::setMaxBitrate, vm::setVideoFormat)
                    CameraOptions(
                        state.camera,
                        vm::setWhiteBalance,
                        vm::setAntiFlicker,
                        vm::setImageNoiseReduction,
                        vm::setMirrorFrontPreview,
                        vm::setVolumeKeys,
                        vm::setKeepZoomOnSwitch,
                        vm::setInfinityFocus,
                    )
                    pip?.let { PipOptions(it, state.videoFormat) }
                    val recordingProblem by PhoneRecording.problem.collectAsState()
                    RecordingGroup(state.recordOnPhone, vm::setRecordOnPhone, recordingProblem)
                    DisplayOptions(state, vm::setOrientationLock, vm::setKeepScreenOn, vm::updateLiveView)
                }
            }
            SettingsTab.AUDIO -> AudioTab(state, vm::setMicChoice, vm::setMicDelayText, vm::saveMicDelay, vm::setAudioBitrate, vm::setNoiseReduction)
            SettingsTab.NETWORK -> {
                NetworkTab(state, vm::setLinkLimit, vm::applyLinkLimits, vm::setKeepLinkLimit, vm::setRegion, vm::setStreamDelay, vm::setKeyId)
                relay?.let { RelayPhoneGroup(it, onOpenRelayMode) }
                SettingsAdvanced("Custom stream delay and auto-grow.") { StreamDelayAdvanced(state, vm::setStreamDelay, vm::setAutoGrow) }
            }
            SettingsTab.CHAT -> Unit // Drawn above, outside this column.
            SettingsTab.OVERLAYS -> {
                OverlaysTab(vm.overlayEditor, actions.onEditLayout, live = actions.streaming)
                SettingsAdvanced("Chrome DevTools for web overlays, and clearing their logins.") {
                    val debugging by overlayWebDebugging.state.collectAsState()
                    SettingsSwitchRow(
                        "Debug web overlays (Chrome DevTools over USB)",
                        debugging,
                        overlayWebDebugging::set,
                        supporting = "Anyone with USB debugging access to this phone can read overlay links and logins. Off again after each app start.",
                    )
                    ClearOverlayDataGroup(state.streamRunning) {
                        clearOverlayWebData()
                        vm.messages.show("Overlay logins and data cleared.")
                    }
                }
            }
            SettingsTab.SWITCHER -> Text(SWITCHER_NOT_AVAILABLE)
            SettingsTab.ACCOUNT -> AccountTab(user, state.resetDone, actions, vm::exportSettings, vm::importSettings, onMessage = { vm.messages.show(it) })
        }
    }
}

@Composable
private fun TitleBar(onBack: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack, modifier = Modifier.size(Spacing.space12)) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
        }
        Spacer(Modifier.width(Spacing.space1))
        Text("Settings", style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun LandscapeLayout(tab: SettingsTab, onTab: (SettingsTab) -> Unit, onBack: () -> Unit, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxSize().windowInsetsPadding(settingsInsets)) {
        Column(
            Modifier.width(240.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(Spacing.space2),
            verticalArrangement = Arrangement.spacedBy(Spacing.space1),
        ) {
            TitleBar(onBack, Modifier.padding(bottom = Spacing.space2))
            for (t in SettingsTab.entries) SideNavItem(t, t == tab) { onTab(t) }
        }
        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Box(Modifier.weight(1f).fillMaxHeight()) { content() }
    }
}

@Composable
private fun SideNavItem(tab: SettingsTab, selected: Boolean, onClick: () -> Unit) {
    val muted = SwTheme.colors.mutedForeground
    Row(
        Modifier.fillMaxWidth().heightIn(min = Spacing.space12)
            .background(if (selected) MaterialTheme.colorScheme.secondary else Color.Transparent, RoundedCornerShape(Radius.md))
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .padding(horizontal = Spacing.space3, vertical = Spacing.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(tab.icon(), contentDescription = null, tint = if (selected) MaterialTheme.colorScheme.onSurface else muted, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(Spacing.space3))
        Text(
            tab.label,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) MaterialTheme.colorScheme.onSurface else muted,
        )
    }
}

/** The tabs on top (SettingsTabRow), the open tab below. */
@Composable
private fun PortraitLayout(tab: SettingsTab, onTab: (SettingsTab) -> Unit, onBack: () -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().windowInsetsPadding(settingsInsets)) {
        TitleBar(onBack, Modifier.padding(horizontal = Spacing.space1))
        SettingsTabRow(tab, onTab)
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}
