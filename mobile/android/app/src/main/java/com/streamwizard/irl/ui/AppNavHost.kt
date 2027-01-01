package com.streamwizard.irl.ui

import android.content.Context
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.util.Consumer
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.streamwizard.irl.AppContainer
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.auth.SignInStatus
import com.streamwizard.irl.media.audio.MicLatencyProbe
import com.streamwizard.irl.media.audio.SharedPreferencesMicDelaySettings
import com.streamwizard.irl.media.audio.activeMicFlow
import com.streamwizard.irl.net.AndroidCarrierReader
import com.streamwizard.irl.net.AndroidPeerLink
import com.streamwizard.irl.net.HotspotPeerProbe
import com.streamwizard.irl.net.channelInfoSourceForBuild
import com.streamwizard.irl.power.SustainedPerformanceWhileLive
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.SharedPreferencesAudioBitrate
import com.streamwizard.irl.settings.SharedPreferencesRecordingSettings
import com.streamwizard.irl.settings.SharedPreferencesScreenSettings
import com.streamwizard.irl.settings.SharedPreferencesStreamSettings
import com.streamwizard.irl.settings.VideoDevice
import com.streamwizard.irl.stream.Diagnostics
import com.streamwizard.irl.stream.EventLog
import com.streamwizard.irl.stream.StreamingService
import com.streamwizard.irl.ui.screens.BatteryHelpScreen
import com.streamwizard.irl.ui.screens.CutOffNotice
import com.streamwizard.irl.ui.screens.EventLogScreen
import com.streamwizard.irl.ui.screens.HomeScreen
import com.streamwizard.irl.ui.screens.KeepScreenOn
import com.streamwizard.irl.ui.screens.LoadingScreen
import com.streamwizard.irl.ui.screens.LoginScreen
import com.streamwizard.irl.ui.screens.batteryHelpSeen
import com.streamwizard.irl.ui.screens.markBatteryHelpSeen
import com.streamwizard.irl.ui.screens.rememberBatteryHelpDone
import com.streamwizard.irl.ui.screens.describe
import com.streamwizard.irl.ui.screens.live.DevIngestOverride
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.ui.screens.settings.AccountActions
import com.streamwizard.irl.ui.screens.settings.DeveloperActions
import com.streamwizard.irl.ui.screens.settings.PrivacySceneSettings
import com.streamwizard.irl.ui.screens.settings.SettingsScreen
import com.streamwizard.irl.ui.screens.settings.SettingsTab
import com.streamwizard.irl.ui.screens.settings.SettingsViewModel
import com.streamwizard.irl.ui.screens.settings.RelayModeScreen
import com.streamwizard.irl.ui.screens.live.LiveScreen
import com.streamwizard.irl.ui.screens.live.LiveViewModel
import com.streamwizard.irl.ui.screens.live.ProvideSwitcherLine
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun AppNavHost(container: AppContainer) {
    val auth = container.authRepository
    val authState by auth.authState.collectAsState()
    val start = startRouteFor(authState)
    if (start == null) {
        LoadingScreen(onRetry = auth::retryLoadSession)
    } else {
        AccountGate(container, authState) { SignedInOrOutNavHost(container, authState, start) }
    }
}

@Composable
private fun SignedInOrOutNavHost(container: AppContainer, authState: AuthState, start: String) {
    val auth = container.authRepository
    val nav = rememberNavController()
    // The start destination is fixed once; later auth changes navigate instead.
    val startRoute = remember { start }
    val signInStatus by auth.signInStatus.collectAsState()
    // Only the "running" flag, not the whole stream state (it changes every 500 ms).
    val controller = container.streamController
    val streamState = controller.state.collectAsState()
    val streamRunning by remember(streamState) { derivedStateOf { streamRunning(streamState.value) } }
    // Every screen, not only Live: a sleeping screen stops the stream (settings opened while live).
    if (streamRunning) KeepScreenOn(LocalContext.current, live = true)
    if (streamRunning && BuildConfig.DEBUG) SustainedPerformanceWhileLive()

    LaunchedEffect(authState, streamRunning) {
        redirectFor(authState, nav.currentDestination?.route, streamRunning)?.let { nav.navigateClearingBackStack(it) }
    }

    // Settings > Overlays > Edit layout (SWIRL-65): the live view opens its layout canvas, once.
    var editLayoutAsked by rememberSaveable { mutableStateOf(false) }

    // Starting or streaming, not stopping: after Stop, Home and Back no longer treat the teardown as live (SWIRL-365).
    val live by remember(streamState) { derivedStateOf { streamState.value.isLive } }

    // The notification's tap, or a fresh start while a stream runs: the stream screen, Home below it (SWIRL-365).
    val activity = LocalContext.current as? ComponentActivity
    var freshStartChecked by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val asked = takeOpenLive(activity?.intent)
        if (asked || !freshStartChecked) nav.openLiveIfLive(controller.state.value.isLive)
        freshStartChecked = true
    }
    DisposableEffect(activity, nav) {
        val listener = Consumer<Intent> { if (takeOpenLive(it)) nav.openLiveIfLive(controller.state.value.isLive) }
        activity?.addOnNewIntentListener(listener)
        onDispose { activity?.removeOnNewIntentListener(listener) }
    }

    // No crossfade: the default 700 ms fade showed the live view and settings at once (SWIRL-398).
    NavHost(
        navController = nav,
        startDestination = startRoute,
        enterTransition = { EnterTransition.None },
        exitTransition = { ExitTransition.None },
    ) {
        composable(Routes.LOGIN) {
            LoginScreen(
                status = signInStatus,
                onSignIn = auth::signInWithTwitch,
                onTokenSignIn = if (BuildConfig.DEBUG) auth::signInWithTokenHash else null,
            )
        }
        composable(Routes.HOME) {
            val context = LocalContext.current
            // Re-read on every visit: the stream screen can change the setting.
            val maxBitrateKbps = remember { MaxVideoBitrate.normalize(SharedPreferencesStreamSettings(context).loadMaxBitrateKbps()) }
            val videoFormat = remember { SharedPreferencesStreamSettings(context).loadVideoFormat() }
            val liveViewNow by container.liveViewPrefs.state.collectAsState()
            // Null until checked, so the checklist does not flash a key note; checked again on every resume
            // (a key made on the website or picked in Settings meanwhile).
            var keyStatus by remember { mutableStateOf<KeyStatus?>(null) }
            val keyScope = rememberCoroutineScope()
            LifecycleResumeEffect(Unit) {
                val job = keyScope.launch { keyStatus = container.ingestKeyStatus() }
                onPauseOrDispose { job.cancel() }
            }
            val batteryHelpDone = rememberBatteryHelpDone()
            HomeScreen(
                user = (authState as? AuthState.SignedIn)?.user,
                maxBitrateKbps = maxBitrateKbps,
                // What the next start asks for (SWIRL-117); a phone that cannot do it gets the default.
                videoHeight = videoFormat.resolution.size.height,
                videoFps = videoFormat.frameRate.fps,
                keyStatus = keyStatus,
                live = live,
                cloudObs = container.cloudObs,
                notice = { CutOffNotice(container.eventLog, onOpenBatteryHelp = { nav.navigate(Routes.BATTERY_HELP_SETTINGS) }) },
                onOpenSettings = { nav.navigate(Routes.SETTINGS) },
                onOpenIngestKey = { nav.navigate("${Routes.SETTINGS}?$SETTINGS_TAB_ARG=${SettingsTab.NETWORK.name}") },
                // The battery help once, before the first stream (SWIRL-303); never when nothing in it is left to do.
                onGoLive = {
                    if (batteryHelpDone) markBatteryHelpSeen(context)
                    nav.navigate(if (batteryHelpSeen(context)) Routes.LIVE else Routes.BATTERY_HELP)
                },
                onBackToStream = { nav.navigate(Routes.LIVE) { launchSingleTop = true } },
                fahrenheit = liveViewNow.fahrenheit,
            )
        }
        composable(Routes.BATTERY_HELP) {
            val context = LocalContext.current
            BatteryHelpScreen(firstRun = true, onBack = { nav.popBackStack() }) {
                markBatteryHelpSeen(context)
                nav.navigate(Routes.LIVE) { popUpTo(Routes.BATTERY_HELP) { inclusive = true } }
            }
        }
        composable(Routes.BATTERY_HELP_SETTINGS) {
            BatteryHelpScreen(firstRun = false, onBack = { nav.popBackStack() }, onContinue = { nav.popBackStack() })
        }
        // Test and debug screens (SWIRL-292): reachable only from Settings > Developer.
        devScreens(container, nav)
        diagnosticsScreen(container, nav)
        composable(Routes.LIVE) {
            val appContext = LocalContext.current.applicationContext
            val vm: LiveViewModel = viewModel(
                factory = viewModelFactory {
                    initializer {
                        LiveViewModel(
                            container.streamController,
                            container::ingestKeyStatus,
                            container.availableNetworks,
                            endpointOverride = { if (BuildConfig.DEBUG) DevIngestOverride(appContext).read() else null },
                            cellularOverride = { if (BuildConfig.DEBUG) DevIngestOverride(appContext).readCellular() else null },
                            // SWIRL-120: no Twitch source yet; debug builds show fake viewers and title (src/debug).
                            channelInfo = channelInfoSourceForBuild(),
                            cloudObs = container.cloudObs,
                            relay = container.relayClient.status,
                            radioProbe = HotspotPeerProbe(AndroidPeerLink(appContext), AndroidCarrierReader(appContext)),
                            overlays = container.overlayPrefs,
                            layouts = container.overlayLayouts,
                            loadScenes = container.overlayScenes::list,
                        )
                    }
                },
            )
            val state by vm.state.collectAsState()
            val cameraState by container.streamCamera.state.collectAsState()
            val pipState by container.streamPip.state.collectAsState()
            val liveView by container.liveViewPrefs.state.collectAsState()
            val chatSettings by container.chatSettingsPrefs.state.collectAsState()
            val overlays by container.overlayPrefs.state.collectAsState()
            LifecycleResumeEffect(Unit) {
                vm.refreshKeyStatus()
                onPauseOrDispose {}
            }
            // Settings > Overlays > Edit layout (SWIRL-65) came here to open the canvas.
            LaunchedEffect(editLayoutAsked) {
                if (!editLayoutAsked) return@LaunchedEffect
                vm.layoutCanvas.open()
                editLayoutAsked = false
            }
            val scope = rememberCoroutineScope()
            // The live view is always dark, also when the phone is in light mode (SWIRL-291).
            // SWIRL-491: the auto switcher's status line in the live view (one line in LiveScreen.kt reads it).
            StreamWizardTheme(darkTheme = true) { ProvideSwitcherLine(container.autoSwitcher, container.cloudObsScenes) {
                StillLiveGuard(live) {
                    vm.stop()
                    nav.popBackStack()
                }
                val workflows = remember { container.workflowButtons() }
                val photoCountdown by container.streamPhoto.countdown.collectAsState()
                val photosTaken by container.streamPhoto.taken.collectAsState()
                LiveScreen(
                    state = state,
                    cameraState = cameraState,
                    camera = container.streamCamera,
                    onPermissionResult = vm::onPermissionResult,
                    onPreviewSurface = vm::onPreviewSurface,
                    onVisible = vm::onVisible,
                    onGoLive = vm::goLive,
                    onStop = vm::stop,
                    onToggleMute = vm::toggleMute,
                    onOpenSettings = { nav.navigate(Routes.SETTINGS) },
                    audio = vm.audio,
                    liveView = liveView,
                    onCover = vm::toggleCover,
                    onSnapshot = container.snapshots::take,
                    pip = container.streamPip,
                    pipState = pipState,
                    overlays = overlays,
                    onOverlaysChange = container.overlayPrefs::update,
                    overlayMix = container.overlayStreamMix,
                    chat = if (liveView.chat) container.subscriber else null,
                    chatSettings = chatSettings,
                    onOpenChatSettings = { nav.navigate("${Routes.SETTINGS}?$SETTINGS_TAB_ARG=${SettingsTab.CHAT.name}") },
                    onOpenIngestKey = { nav.navigate("${Routes.SETTINGS}?$SETTINGS_TAB_ARG=${SettingsTab.NETWORK.name}") },
                    // The browser opens over the app; the stream keeps running in its service. A fresh
                    // token lets the paused session recovery ask for a new session by itself (SWIRL-371).
                    // A second tap while the browser is opening does nothing.
                    onSignIn = { if (signInStatus != SignInStatus.InProgress) scope.launch { auth.signInWithTwitch() } },
                    signInMessage = when (val s = signInStatus) {
                        is SignInStatus.Failed -> s.message
                        is SignInStatus.Notice -> s.message
                        else -> null
                    },
                    onStartCloudObs = vm::startCloudObs,
                    onResetDelay = vm::resetDelay,
                    onStreamHere = vm::streamHere,
                    onCloudObsErrorShown = vm::cloudObsErrorShown,
                    scenes = container.cloudObsScenes,
                    obsLink = container.cloudObsLink,
                    layoutCanvas = vm.layoutCanvas,
                    workflows = workflows,
                    photoCountdown = photoCountdown,
                    photosTaken = photosTaken,
                    phoneMessages = container.phoneMessages,
                    onCanvasSnap = { on -> container.liveViewPrefs.update { it.copy(canvasSnap = on) } },
                )
            } }
        }
        composable(
            "${Routes.SETTINGS}?$SETTINGS_TAB_ARG={$SETTINGS_TAB_ARG}",
            arguments = listOf(navArgument(SETTINGS_TAB_ARG) { type = NavType.StringType; nullable = true; defaultValue = null }),
        ) { entry ->
            val startTab = entry.arguments?.getString(SETTINGS_TAB_ARG)?.let { name -> SettingsTab.entries.firstOrNull { it.name == name } }
            // Sign-out flips the auth state to SignedOut; the redirect above returns to Login.
            val context = LocalContext.current
            val appContext = context.applicationContext
            val scope = rememberCoroutineScope()
            val vm: SettingsViewModel = viewModel(
                factory = viewModelFactory {
                    initializer {
                        SettingsViewModel(
                            container.streamController,
                            activeMic = activeMicFlow(appContext),
                            micDelays = SharedPreferencesMicDelaySettings(appContext),
                            videoDevice = { VideoDevice.read(appContext) },
                            audioBitrate = SharedPreferencesAudioBitrate(appContext),
                            screen = SharedPreferencesScreenSettings(appContext),
                            liveView = container.liveViewPrefs,
                            loadKeys = container.liveSessionApi::keys,
                            recording = SharedPreferencesRecordingSettings(appContext),
                            camera = container.streamCamera,
                            loadLenses = { withContext(Dispatchers.IO) { CameraInventory.cached(appContext).lenses } },
                            knownLenses = CameraInventory.last?.lenses.orEmpty(),
                            regions = container.ingestRegions,
                            loadRegions = container.liveSessionApi::listRegions,
                            pip = container.streamPip,
                            overlays = container.overlayPrefs,
                            loadScenes = container.overlayScenes::list,
                        )
                    }
                },
            )
            val state by vm.state.collectAsState()
            var devOn by remember { mutableStateOf(DevScreens.isOn(appContext)) }
            val recordDiagnostics by container.diagnosticsSettings.record.collectAsState()
            SettingsScreen(
                state = state,
                vm = vm,
                user = (authState as? AuthState.SignedIn)?.user,
                onBack = { nav.popBackStack() },
                pip = container.streamPip,
                startTab = startTab ?: SettingsTab.VIDEO,
                actions = AccountActions(
                    onLogOut = { auth.signOut() },
                    onDeleteAccount = { deleteAccountAndSignOut(container.accountApi::delete, auth::signOut) },
                    streaming = streamRunning,
                    onOpenEventLog = { nav.navigate(Routes.EVENT_LOG) },
                    onOpenBatteryHelp = { nav.navigate(Routes.BATTERY_HELP_SETTINGS) },
                    onShareEventLog = {
                        scope.sendDiagnostics(context, container.eventLog) { vm.messages.show("Could not make the event log file. Try again.") }
                    },
                    recordDiagnostics = recordDiagnostics,
                    onRecordDiagnostics = { on -> if (on) container.diagnosticsRecorder.turnOn() else container.diagnosticsRecorder.turnOff() },
                    onOpenSendDiagnostics = { nav.navigate(Routes.SEND_DIAGNOSTICS) },
                    onResetSettings = {
                        devOn = BuildConfig.DEBUG
                        vm.resetSettings { withContext(Dispatchers.IO) { Diagnostics.resetSettings(appContext) } }
                        // Same file as the live view settings (cleared above); this resets the values in memory.
                        container.chatSettingsPrefs.reset()
                        container.privacyScenePrefs.set(null)
                    },
                    onDeveloperTools = { on ->
                        DevScreens.set(appContext, on)
                        devOn = on
                    },
                    onEditLayout = {
                        editLayoutAsked = true
                        // Back to the live view on the stack (its view model stays), or a new one above Home.
                        if (!nav.popBackStack(Routes.LIVE, inclusive = false)) {
                            nav.navigate(Routes.LIVE) {
                                popUpTo(Routes.HOME)
                                launchSingleTop = true
                            }
                        }
                    },
                    developer = if (devOn) {
                        DeveloperActions(
                            onCheckApi = { container.supabaseUserApi.currentUser().describe() },
                            onOpenSessionDebug = { nav.navigate(Routes.SESSION_DEBUG) },
                            onOpenCameraTest = { nav.navigate(Routes.CAMERA_TEST) },
                            onOpenStreamTest = { nav.navigate(Routes.STREAM_TEST) },
                            canTurnOff = !BuildConfig.DEBUG,
                            onMicLatencyTest = { MicLatencyProbe.run(appContext) },
                        )
                    } else {
                        null
                    },
                ),
                chatPrefs = container.chatSettingsPrefs,
                relay = container.relayFinder,
                onOpenRelayMode = { nav.navigate(Routes.RELAY_MODE) },
                privacyScene = PrivacySceneSettings(container.cloudObsScenes, container.cloudObsLink, container.cloudObs, container.privacyScenePrefs),
                switcher = container.autoSwitcher,
            )
        }
        composable(Routes.RELAY_MODE) {
            RelayModeScreen(onBack = { nav.popBackStack() })
        }
        composable(Routes.EVENT_LOG) {
            val context = LocalContext.current
            val scope = rememberCoroutineScope()
            val lines by container.eventLog.lines.collectAsState()
            EventLogScreen(
                lines = lines,
                onBack = { nav.popBackStack() },
                onShare = { scope.sendDiagnostics(context, container.eventLog) },
            )
        }
    }
}

/** Writes the diagnostics file off the main thread, then opens the share chooser. */
private fun CoroutineScope.sendDiagnostics(context: Context, log: EventLog, onFailed: () -> Unit = {}) = launch {
    val chooser = withContext(Dispatchers.IO) {
        runCatching { Diagnostics.shareIntent(context, log.lines.value) }
    }.getOrElse {
        // A full disk must not crash the app; the reason goes to the log the user can still read.
        log.add("diagnostics file failed: ${it.javaClass.simpleName}")
        onFailed()
        return@launch
    }
    context.startActivity(chooser)
}

private fun NavHostController.navigateClearingBackStack(route: String) = navigate(route) {
    popUpTo(graph.id) { inclusive = true }
    launchSingleTop = true
}

/** Settings' optional argument: the [SettingsTab] name it opens on; without it Video. */
private const val SETTINGS_TAB_ARG = "tab"

/** Whether [intent] asks for the stream screen; clears its action so it is handled once. */
private fun takeOpenLive(intent: Intent?): Boolean {
    if (intent?.action != StreamingService.ACTION_OPEN_LIVE) return false
    intent.action = null
    return true
}

/** The stream screen above Home ([opensLiveFor]); back to the one on the stack if there is one, so its view model stays. */
private fun NavHostController.openLiveIfLive(live: Boolean) {
    if (!opensLiveFor(currentDestination?.route, live)) return
    if (popBackStack(Routes.LIVE, inclusive = false)) return
    navigate(Routes.LIVE) {
        popUpTo(Routes.HOME)
        launchSingleTop = true
    }
}

/**
 * Back while [live] asks first (SWIRL-365): leaving by accident must not look like the stream
 * ended. Stop runs [onStop]; Stay keeps the screen.
 */
@Composable
internal fun StillLiveGuard(live: Boolean, onStop: () -> Unit) {
    var ask by remember { mutableStateOf(false) }
    BackHandler(enabled = live) { ask = true }
    if (!ask || !live) return
    AlertDialog(
        onDismissRequest = { ask = false },
        title = { Text("You're still live") },
        text = { Text("Stop the stream to leave this screen, or stay.") },
        confirmButton = {
            TextButton(onClick = {
                ask = false
                onStop()
            }) { Text("Stop") }
        },
        dismissButton = { TextButton(onClick = { ask = false }) { Text("Stay") } },
    )
}
