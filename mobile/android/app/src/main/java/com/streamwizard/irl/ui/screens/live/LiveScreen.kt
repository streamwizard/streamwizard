package com.streamwizard.irl.ui.screens.live

import android.view.Surface
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import com.streamwizard.irl.ui.screens.findActivity
import androidx.lifecycle.Lifecycle
import androidx.activity.ComponentActivity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.lifecycle.compose.LifecycleStartEffect
import com.streamwizard.irl.chat.ChatSettings
import com.streamwizard.irl.chat.ChatSide
import com.streamwizard.irl.chat.WsSubscriber
import com.streamwizard.irl.media.audio.MicNotice
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.media.audio.rememberEarbudsConnected
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.media.camera.formatZoom
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.settings.LiveViewSettings
import com.streamwizard.irl.phone.PhoneMessages
import com.streamwizard.irl.phone.PhotoCountdown
import com.streamwizard.irl.stream.PhoneRecording
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.screens.CameraPreviewWithGestures
import com.streamwizard.irl.ui.screens.HideSystemBars
import com.streamwizard.irl.ui.screens.KeepScreenOn
import com.streamwizard.irl.ui.screens.LockLandscape
import com.streamwizard.irl.ui.screens.ZoomPill
import com.streamwizard.irl.ui.screens.evRowEndInset
import com.streamwizard.irl.ui.screens.live.canvas.LayoutCanvas
import com.streamwizard.irl.ui.screens.live.canvas.LayoutCanvasControl
import com.streamwizard.irl.ui.screens.zoomPillWidth
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.workflows.WorkflowButtons
import kotlinx.coroutines.delay

/**
 * The live camera view (SWIRL-289, layout A): the preview full screen with plates on it, a
 * control rail on the right edge. Before going live the camera and microphone run too while the
 * screen is started (SWIRL-318, [onVisible]), with Go live (the saved stream key; SWIRL-48
 * replaces it) on the rail. The stream belongs to the controller and outlives this screen, like
 * on the Stream test screen.
 */
@Composable
fun LiveScreen(
    state: LiveState,
    cameraState: CameraUiState,
    camera: CameraControl,
    /** (camera, microphone) granted. */
    onPermissionResult: (Boolean, Boolean) -> Unit,
    onPreviewSurface: (Surface?) -> Unit,
    /** The screen is started (true) or stopped: the pre-live camera and microphone follow it. */
    onVisible: (visible: Boolean, keepCamera: Boolean) -> Unit,
    onGoLive: () -> Unit,
    onStop: () -> Unit,
    onToggleMute: () -> Unit,
    onOpenSettings: () -> Unit,
    audio: LiveAudioActions,
    liveView: LiveViewSettings = LiveViewSettings(),
    /** Saves a still of the stream to the gallery (SWIRL-122); null hides the button. */
    onSnapshot: (() -> Unit)? = null,
    /** Picture-in-picture (SWIRL-347); null hides its button. */
    pip: PipControl? = null,
    pipState: PipState = PipState(),
    /** Web overlays (SWIRL-62); the switched-on ones show over the preview, never in the stream. */
    overlays: List<Overlay> = emptyList(),
    /** Saves a change to [overlays] (the mixer's volume and mute, SWIRL-359). */
    onOverlaysChange: ((List<Overlay>) -> List<Overlay>) -> Unit = {},
    /** Where the phone overlays' sound goes into the stream (SWIRL-363); null: nowhere. */
    overlayMix: OverlayStreamMix? = null,
    /** The built-in chat (SWIRL-64); null: switched off. [chatSettings]: what it shows (SWIRL-433), its gear opens [onOpenChatSettings]. */
    chat: WsSubscriber? = null,
    chatSettings: ChatSettings = ChatSettings(),
    onOpenChatSettings: (() -> Unit)? = null,
    /** Settings on the tab with the stream key (the pre-live note's button, SWIRL-371). */
    onOpenIngestKey: () -> Unit = onOpenSettings,
    /** Starts a new sign-in (the login-expired banner's button, SWIRL-371); null: no button. */
    onSignIn: (() -> Unit)? = null,
    /** The live-on-another-phone banner's button (SW-882). */
    onStreamHere: () -> Unit = {},
    /** The sign-in's failure or notice; shown as the rail hint after a tap on Sign in here. */
    signInMessage: String? = null,
    /** Privacy screen / Starting soon in the stream (SWIRL-379); null hides the buttons. */
    onCover: ((StreamCover) -> Unit)? = null,
    /** The "OBS off" chip's tap (SWIRL-415). */
    onStartCloudObs: () -> Unit = {},
    /** The link sheet's "Back to normal delay" (SWIRL-391). */
    onResetDelay: () -> Unit = {},
    /** The Cloud OBS start's error went to the rail hint. */
    onCloudObsErrorShown: () -> Unit = {},
    /** Cloud OBS scenes (SWIRL-419) and the owner of the socket to Cloud OBS (SWIRL-431, SWIRL-50); null: no scene list. */
    scenes: CloudObsScenes? = null,
    obsLink: CloudObsLink? = null,
    /** The layout canvas (SWIRL-65); null: no button, no canvas. */
    layoutCanvas: LayoutCanvasControl? = null,
    onCanvasSnap: (Boolean) -> Unit = {},
    /** The streamer's own workflow buttons in the drawer; null: none. */
    workflows: WorkflowButtons? = null,
    /** A workflow's photo of the stream is about to be taken; null: none. */
    photoCountdown: PhotoCountdown? = null,
    /** Goes up with every photo taken: a flash. */
    photosTaken: Int = 0,
    /** What workflows tell the streamer; null: none. */
    phoneMessages: PhoneMessages? = null,
) {
    val context = LocalContext.current
    val hint = remember { RailHint() }
    // Not again when Home showed it already.
    LaunchedEffect(state.cloudObs.error, state.cloudObs.errorSeen) {
        state.cloudObs.error?.takeIf { !state.cloudObs.errorSeen }?.let { hint.show(it); onCloudObsErrorShown() }
    }
    var signInTapped by remember { mutableStateOf(false) }
    LaunchedEffect(signInMessage) { if (signInTapped) signInMessage?.let(hint::show) }
    val chatRight = chat != null && chatSettings.side == ChatSide.RIGHT
    // shortcut: chat runs only while the live screen shows, move to the service when TTS (follow-up ticket) needs it
    if (chat != null) LifecycleStartEffect(chat) {
        chat.setChat(true)
        onStopOrDispose { chat.setChat(false) }
    }
    CloudObsSceneEvents(obsLink)
    // While the small camera runs, a flip swaps the pictures instead (rail and double tap).
    val liveCamera = rememberPipCamera(camera, pip, pipState)
    LockLandscape(context, camera, pin = cameraState.orientationLock && state.stream.isLive)
    KeepScreenOn(context, live = state.stream.isLive)
    HideSystemBars(context)
    // Before onVisible's effect: back from system Settings the new permissions count first.
    val preLiveAction = rememberPreLiveActions(state, onPermissionResult, onOpenIngestKey, hint::show)
    val activityLifecycle = remember(context) { (context.findActivity() as? ComponentActivity)?.lifecycle }
    LifecycleStartEffect(Unit) {
        onVisible(true, false)
        // SWIRL-402: hidden while the app stays started = a screen on top (settings): keep the camera warm.
        onStopOrDispose { onVisible(false, activityLifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true) }
    }
    val size = cameraState.previewSize ?: state.stream.previewSize
    val earbuds = rememberEarbudsConnected()
    // SWIRL-65: the canvas takes the whole screen; the camera keeps running under it (no camera gestures).
    if (layoutCanvas?.isOpen == true) {
        return LayoutCanvas(layoutCanvas, overlays, size?.let { it.width.toFloat() / it.height }, liveView.canvasSnap, onCanvasSnap, pip, pipState, cameraState.mirrorFrontPreview) {
            if (state.cameraGranted && size != null) CameraPreviewWithGestures(size, onPreviewSurface, cameraState, liveCamera, overlays = false, zoomPill = false, mixed = pipState.mixedPreview, flipOnDoubleTap = false)
        }
    }
    LiveLayout(
        state = state,
        health = rememberPhoneHealth()?.withPowerHeat(state.stream.powerHeat),
        fahrenheit = liveView.fahrenheit,
        zoom = formatZoom(cameraState.zoom).takeIf { state.cameraGranted && size != null && cameraState.zoomSupport.canZoom },
        canFlip = cameraState.canFlip || pipState.active,
        onFlip = liveCamera::flip,
        torchSupported = cameraState.torchSupported,
        torchOn = cameraState.torch,
        onToggleTorch = { camera.setTorch(!cameraState.torch) },
        onGoLive = onGoLive,
        onStop = onStop,
        onToggleMute = onToggleMute,
        onOpenSettings = onOpenSettings,
        overlay = {
            LiveAudioOverlay(state.stream, audio, overlays, earbuds, onOverlaysChange)
            photoCountdown?.let { LivePhotoCountdown(it) }
            LivePhotoFlash(photosTaken)
        },
        touchLock = liveView.touchLockWhileLive,
        hideControlsAfterMs = liveView.hideControlsAfterS * 1_000L,
        // The picture comes from the encoder, which runs only with the camera permission.
        onSnapshot = onSnapshot.takeIf { state.cameraGranted },
        pip = pip?.let { pipButton(pipState, it::setEnabled) },
        chat = chat?.let { c -> { locked, large -> LiveChat(c, locked, large = large, settings = chatSettings, onOpenSettings = onOpenChatSettings) } },
        chatRight = chatRight,
        onPreLiveAction = preLiveAction,
        onSignIn = onSignIn?.let { signIn -> { signInTapped = true; signIn() } },
        onStreamHere = onStreamHere,
        hint = hint,
        onCover = onCover,
        onStartCloudObs = onStartCloudObs,
        scenes = scenes,
        onResetDelay = onResetDelay,
        onEditLayout = layoutCanvas?.takeIf { !state.stream.isLive }?.let { it::open },
        workflows = workflows,
        phoneMessages = phoneMessages,
    ) { bare ->
        // The screen's width: the EV row's gap to the rail is the screen's, the preview may be narrower.
        if (state.cameraGranted && size != null) BoxWithConstraints(Modifier.matchParentSize(), contentAlignment = Alignment.Center) {
            val screenWidth = maxWidth
            // The AE/AF LOCK badge goes under the MIC MUTED and cover pills too.
            val pills = listOf(state.stream.micMuted, state.stream.cover != StreamCover.None).count { it }
            val badgeTop = LOCK_BADGE_TOP_ON_LIVE + (MIC_MUTED_PILL_HEIGHT + 8.dp) * pills
            Box(contentAlignment = Alignment.Center) {
                CameraPreviewWithGestures(
                    size, onPreviewSurface, cameraState, liveCamera, evBottomInset = EV_ROW_BOTTOM_ON_LIVE, lockBadgeTopInset = badgeTop, overlays = !bare,
                    zoomPill = false, mixed = pipState.mixedPreview, flipOnDoubleTap = !state.stream.isLive,
                    // The chat on the right (SWIRL-437): the row goes to the free bottom start, above the links plate.
                    evEndInset = { previewWidth -> evRowEndInset(screenWidth, previewWidth, if (chatRight) LIVE_EDGE else EV_ROW_END_ON_LIVE) },
                    evAtStart = chatRight,
                    // Dark screen: only the picture goes; the overlays (and their sound in the stream) stay.
                    surface = !LocalLiveDark.current,
                ) {
                    LiveOverlay(overlays, overlayMix, Modifier.matchParentSize())
                }
                if (liveView.framingGuides) LiveFramingGuides(Modifier.matchParentSize())
                // The stage also draws the preview for a stream overlay alone (SWIRL-358): no PiP to swap then.
                if (pip != null && pipState.mixedPreview && pipState.active && !bare) LivePipArea(pipState.settings.layout, pip::swap, Modifier.matchParentSize())
            }
        }
    }
}

@Composable
internal fun LiveLayout(
    state: LiveState,
    health: PhoneHealth?,
    fahrenheit: Boolean = false,
    /** The zoom pill's text ("1.0x"); null: none. In the top row, beside the viewers plate (SWIRL-346). */
    zoom: String? = null,
    canFlip: Boolean,
    onFlip: () -> Unit,
    torchSupported: Boolean,
    torchOn: Boolean,
    onToggleTorch: () -> Unit,
    onGoLive: () -> Unit,
    onStop: () -> Unit,
    onToggleMute: () -> Unit,
    onOpenSettings: () -> Unit,
    /** Drawn over everything else (the mic meter and audio panel, SWIRL-116). */
    overlay: @Composable BoxScope.() -> Unit = {},
    /** Touch lock setting (SWIRL-121): locks when the stream goes live. */
    touchLock: Boolean = false,
    onSnapshot: (() -> Unit)? = null,
    pip: PipButton? = null,
    /**
     * The chat panel (SWIRL-64), above the links plate. Stays while locked, like the web overlays; `locked`: it takes no touches.
     * `large`: the rail's chat button made it big (SWIRL-371). Null: no chat, no button.
     */
    chat: (@Composable (locked: Boolean, large: Boolean) -> Unit)? = null,
    /** The chat at the bottom end, left of the rail and above the mic meter, instead of above the links plate (SWIRL-437). */
    chatRight: Boolean = false,
    /** Clean mode's delay (SWIRL-376); 0: never. */
    hideControlsAfterMs: Long = CLEAN_AFTER_MS,
    /** Starts in clean mode (previews). */
    startClean: Boolean = false,
    /** The pre-live note's and the mic button's fixes (SWIRL-371). */
    onPreLiveAction: (PreLiveAction) -> Unit = {},
    /** The login-expired banner's button (SWIRL-371); null: no button. */
    onSignIn: (() -> Unit)? = null,
    /** The live-on-another-phone banner's button (SW-882). */
    onStreamHere: () -> Unit = {},
    /** The short hint by the rail: "Hold to stop", why Go live is off, "Saving snapshot…", sign-in trouble (SWIRL-371). */
    hint: RailHint = remember { RailHint() },
    /** The cover buttons (SWIRL-379); null: none. */
    onCover: ((StreamCover) -> Unit)? = null,
    onStartCloudObs: () -> Unit = {},
    scenes: CloudObsScenes? = null,
    onResetDelay: () -> Unit = {},
    /** The drawer's layout canvas button (SWIRL-65); null: none (while live). */
    onEditLayout: (() -> Unit)? = null,
    /** The workflow buttons on top in the drawer; null: none. */
    workflows: WorkflowButtons? = null,
    /** Shown over everything, also locked and on the dark screen; null: none. */
    phoneMessages: PhoneMessages? = null,
    /** The camera preview; `bare` (locked, or clean mode, SWIRL-366): hide its controls (EV row, zoom, AE/AF badge). */
    preview: @Composable BoxScope.(bare: Boolean) -> Unit,
) {
    val stream = state.stream
    // The stream an unlock belongs to: its start time (STARTING_STREAM before it streams). Saveable,
    // so a trip to another screen keeps it; any other stream, also one started elsewhere, is locked.
    val streamKey = stream.streamingSinceUs ?: STARTING_STREAM
    var unlockedFor by rememberSaveable { mutableStateOf(NOT_UNLOCKED) }
    // The drawer's Lock screen button (SWIRL-376): the same lock, before or during live, until the unlock or the stream's end.
    var lockedByHand by rememberSaveable { mutableStateOf(false) }
    // Saveable: after process death only a real end of a stream clears the hand lock, not the first composition.
    var wasLive by rememberSaveable { mutableStateOf(stream.isLive) }
    LaunchedEffect(stream.isLive) {
        if (!stream.isLive) unlockedFor = NOT_UNLOCKED
        if (wasLive && !stream.isLive) lockedByHand = false
        wasLive = stream.isLive
    }
    val locked = lockedByHand || (touchLock && stream.isLive && unlockedFor != streamKey)
    // Dark screen (SWIRL-376): only while streaming, ends with the stream.
    var dark by rememberSaveable { mutableStateOf(false) }
    val streaming = stream.phase == StreamPhase.STREAMING
    LaunchedEffect(streaming) { if (!streaming) dark = false }
    val darkOn = dark && streaming
    // Dark: nothing under the black layer takes keyboard focus either.
    val asleep = cleanKeep(darkOn)
    var chatSize by rememberSaveable { mutableStateOf(ChatSize.SMALL) }
    var snapshotFlashes by remember { mutableIntStateOf(0) }
    var showLinks by rememberSaveable { mutableStateOf(false) }
    var showScenes by rememberSaveable { mutableStateOf(false) }
    // shortcut: kept while the app runs, not saved; move it to LiveViewSettings if streamers want it remembered.
    var infoShown by rememberSaveable { mutableStateOf(true) }
    // The plate that opens the detail shows while streaming and before live; close the detail between.
    LaunchedEffect(stream.phase) { if (stream.phase != StreamPhase.STREAMING && !state.idle) showLinks = false }
    // Link kinds seen this stream: Android drops a lost network's link, the plate keeps it as Down.
    var seenKinds by remember { mutableStateOf(emptySet<LinkKind>()) }
    LaunchedEffect(stream.phase, stream.links) {
        seenKinds = if (stream.phase == StreamPhase.STREAMING) seenKinds + stream.links.map { it.kind } else emptySet()
    }
    val linkRows = linkHealth(stream.links, seenKinds, state.radios)
    // Before live: network state only (SWIRL-318); null hides the plate and the detail.
    val preLiveRows = if (state.idle) state.networks?.let { preLiveLinkRows(it, state.cellularStandby, state.radios) } else null
    val detailRows = if (stream.phase == StreamPhase.STREAMING) linkRows else preLiveRows
    // The rows went away (networks unknown): close, so the sheet does not pop open again when they return.
    LaunchedEffect(detailRows == null) { if (detailRows == null) showLinks = false }
    // Keyed on the count: the same hint again shows for another full time.
    LaunchedEffect(hint.shows) {
        delay(hint.ms)
        hint.clear()
    }
    val note = if (stream.phase == StreamPhase.STREAMING) null else preLiveNote(state)
    val goLiveReason = goLiveBlockedReason(state)
    // SWIRL-416: Go live with Cloud OBS off asks first; the ask ends once OBS is no longer off or the stream runs.
    var askObs by remember { mutableStateOf(false) }
    val obsOff = state.cloudObs.canStart && !stream.isLive
    // Reset too, or the ask would pop up again on its own when OBS goes off later.
    LaunchedEffect(obsOff) { if (!obsOff) askObs = false }
    val goLiveOrAsk: () -> Unit = { if (obsOff) askObs = true else onGoLive() }
    // Go live may have been blocked while the dialog was open: say why.
    val goAnyway: () -> Unit = {
        askObs = false
        goLiveBlockedReason(state)?.let { hint.show(it.text) } ?: onGoLive()
    }
    if (askObs && obsOff) CloudObsOffDialog(onStartObs = { askObs = false; onStartCloudObs() }, onGoAnyway = goAnyway, onDismiss = { askObs = false })
    // Every open sheet (links, audio) counts itself in: no clean mode under one.
    val openSheets = remember { OpenLiveSheets() }
    val clean = rememberCleanMode(stream.phase == StreamPhase.STREAMING, locked, sheetOpen = openSheets.count > 0, hideControlsAfterMs, start = startClean)
    // What clean mode hides (SWIRL-366); LIVE/time, MIC MUTED, the banner, the chat, the battery, links and mic meter stay (SWIRL-376).
    val hidden = cleanFade(clean.on)
    val drawer = rememberLiveDrawer()
    val drawerScope = rememberCoroutineScope()
    val overDrawer = if (drawer.visible) Modifier.zIndex(1f) else Modifier
    // Before the first look in the drawer, and again at each one: a workflow may be new or switched off since.
    if (workflows != null) LaunchedEffect(workflows, drawer.open) { if (drawer.open || workflows.view.value.buttons == null) workflows.load() }
    // Shut behind the lock, by hand or on its own: the unlock shows the plain live view.
    LaunchedEffect(locked) { if (locked) drawer.slide(drawerScope, false) }
    CompositionLocalProvider(LocalOpenLiveSheets provides openSheets, LocalLiveDark provides darkOn) {
        BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black).then(clean.watch), contentAlignment = Alignment.Center) {
            preview(locked || clean.on || darkOn)
            SnapshotFlash(snapshotFlashes)
            // Dims the preview; the status, links and warning plates stay readable above it.
            if (locked) Box(Modifier.matchParentSize().background(LockDim))
            val edge = Modifier.padding(LIVE_EDGE)
            val micNotice by MicNotice.text.collectAsState()
            val recordingProblem by PhoneRecording.problem.collectAsState()
            val banner = troubleBanner(stream, micNotice, recordingProblem)
            val timedNotice = rememberTimedNotice(stream)
            NoticeHaptic(banner)
            // Not clickable while locked (TalkBack would still open the detail behind the lock) nor clean
            // (the plate is hidden, and its column sits above the tap catcher then).
            val opensDetail = Modifier.clip(RoundedCornerShape(Radius.lg))
                .then(if (locked || clean.on) Modifier else Modifier.clickable(onClickLabel = "Link details") { showLinks = true })
                .sizeIn(minHeight = 48.dp)
            // Clean mode lifts the chat's and the top plates' columns above the tap catcher, so the chat
            // scrolls; nothing else in them takes a touch then, so those still reach the catcher.
            val aboveCatcher = if (clean.on) Modifier.zIndex(1f) else Modifier
            // Bottom start, clear of the picture's middle and the mic meter: the chat, then the links plate.
            val chatPanel: @Composable () -> Unit = { if (chat != null && chatSize != ChatSize.HIDDEN) Box(if (clean.on) clean.chat else Modifier) { chat(locked, chatSize == ChatSize.LARGE) } }
            Column(edge.align(Alignment.BottomStart).then(aboveCatcher).then(asleep).then(switcherMark(SwitcherMark.COLUMN)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!chatRight) chatPanel()
                if (stream.phase == StreamPhase.STREAMING) {
                    // The banner says it already; the line keeps its room, so the chat above does not jump.
                    LinksPlate(linkRows, cleanKeep(clean.on).then(opensDetail), statusVisible = banner == null)
                } else {
                    note?.let { PreLiveNotePlate(it, onPreLiveAction) }
                    // No status line: nothing streams yet.
                    preLiveRows?.let { LinksPlate(it, opensDetail, showStatus = false) }
                }
            }
            // The chat on the right (SWIRL-437): bottom end, clear of the rail, above the mic meter's row; the rail's hint goes above it.
            var rightChatHeight by remember { mutableIntStateOf(0) }
            if (chatRight) Box(Modifier.align(Alignment.BottomEnd).padding(bottom = RAIL_HINT_BOTTOM, end = 96.dp).onSizeChanged { rightChatHeight = it.height }.then(aboveCatcher).then(asleep).then(switcherMark(SwitcherMark.CHAT_RIGHT))) { chatPanel() }
            val hintLift = if (chatRight && rightChatHeight > 0) with(LocalDensity.current) { rightChatHeight.toDp() } + 8.dp else 0.dp
            // Top plates, the warning banner under them: at any font scale it never covers LIVE/time or the
            // phone plate (SWIRL-317), and starts as high as they allow (SWIRL-377, [NoticeRoom]). Drawn after
            // the chat: on a small phone the banner covers the chat, not the other way round (SWIRL-366).
            val room = remember { NoticeRoom() }
            val pillMax = maxWidth * COVER_PILL_SHARE
            Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().then(aboveCatcher).then(asleep)) {
                Row(Modifier.fillMaxWidth().then(switcherMark(SwitcherMark.TOP_ROW))) {
                    // The cover pill leaves the phone plate whole (SWIRL-495): under a status plate it claims no width and wraps
                    // in the plate's; without one (starting, stopping) it takes at most [COVER_PILL_SHARE] of the row, or its longest word.
                    val statusAbovePill = stream.phase == StreamPhase.STREAMING || state.idle
                    Column(room.status.then(switcherMark(SwitcherMark.STATUS)).then(edge).then(if (statusAbovePill) Modifier.width(IntrinsicSize.Max) else Modifier), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (stream.phase == StreamPhase.STREAMING) {
                            // A tap hides or shows the info lines; not while locked (TalkBack would still reach it) nor clean.
                            val hides = if (locked) Modifier else Modifier.clip(RoundedCornerShape(Radius.lg))
                                .then(if (clean.on) Modifier else Modifier.clickable(onClickLabel = if (infoShown) "Hide stream info" else "Show stream info") { infoShown = !infoShown })
                                .sizeIn(minHeight = 48.dp)
                            // Clean mode fades the lines but keeps their room: MIC MUTED and the banner stay put.
                            StatusPlate(
                                stream.streamingForUs ?: 0, bitrateLine(stream), hides,
                                info = streamInfoText(streamInfo(stream)), infoShown = infoShown, canHide = !locked,
                                reconnecting = reconnecting(stream), lines = hidden,
                            )
                        } else if (state.idle) {
                            PreLiveStatusPlate(START_QUALITY_TEXT)
                        }
                        if (stream.micMuted) MicMutedPill()
                        if (stream.cover != StreamCover.None) CoverPill(stream.cover, scenes, maxWidth = if (statusAbovePill) Dp.Infinity else pillMax)
                    }
                    // Between the corner plates, cut to the room left there (SWIRL-296); nothing while Twitch is not live.
                    // The zoom pill takes its room first, so the viewers plate never runs under it (SWIRL-346).
                    BoxWithConstraints(Modifier.weight(1f).then(room.middle).padding(top = LIVE_EDGE, end = LIVE_EDGE).then(hidden), contentAlignment = Alignment.TopCenter) {
                        // Hidden while locked, like the preview's other controls; whole or not at all (SWIRL-366).
                        val pill = zoom?.takeIf { !locked && zoomPillWidth(it) <= maxWidth }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            state.channel?.let { ViewersPlate(it, Modifier.weight(1f, fill = false)) }
                            pill?.let { ZoomPill(it) }
                        }
                    }
                    // While locked only the plates that show state stay. Clean mode keeps it whole (SWIRL-376).
                    if (!locked) PhonePlate(health, fahrenheit, room.phone.padding(top = 16.dp, end = 96.dp).then(cleanKeep(clean.on)), state.cloudObs, onStartCloudObs.takeIf { !clean.on }, { showScenes = true }.takeIf { !clean.on && scenes != null })
                }
                // Not while locked: like every other control, the button waits for the unlock.
                val onBannerAction: ((BannerAction) -> Unit)? = when {
                    locked -> null
                    banner?.action == BannerAction.STREAM_HERE -> { _ -> onStreamHere() }
                    else -> onSignIn?.let { signIn -> { _ -> signIn() } }
                }
                LiveNoticeStack(banner, timedNotice, room.place, onAction = onBannerAction)
            }
            SwitcherLayer(calm = locked || clean.on, live = streaming, chatKey = Triple(chatSize, chatRight, chat != null)) // SWIRL-491: nothing moves for it.
            // While locked only the plates above stay; the controls and the mic meter (where the unlock control sits) go.
            if (!locked) {
                ControlRail(
                    micMuted = stream.micMuted,
                    micGranted = state.micInStream,
                    onToggleMute = onToggleMute,
                    // Switch and torch act on the camera, which runs only with its permission.
                    canFlip = canFlip && state.cameraGranted,
                    onFlip = onFlip,
                    live = stream.isLive,
                    canGoLive = state.canGoLive,
                    // A missing mic or internet warns first, a second tap goes (SWIRL-378).
                    onGoLive = { hint.goLiveTap(state, note, goLiveOrAsk) },
                    onStop = onStop,
                    onStopTapped = { hint.show("Hold to stop") },
                    drawer = drawer,
                    // Over the open drawer's scrim, so mic, Privacy and Stop stay in reach.
                    modifier = edge.align(Alignment.CenterEnd).then(overDrawer).then(hidden).then(asleep).then(switcherMark(SwitcherMark.RAIL)),
                    pipSwaps = pip?.swaps == true,
                    // A running stream keeps the mic it started with: a grant now would not reach viewers.
                    onFixMic = { if (stream.isLive) hint.show("Mic works from the next stream") else onPreLiveAction(PreLiveAction.GRANT_MIC) },
                    goLiveBlockedReason = goLiveReason?.text,
                    goLiveWarning = goLiveWarning(state)?.text,
                    onGoLiveBlocked = { hint.goLiveTap(state, note, goLiveOrAsk) },
                    chat = chatSize.takeIf { chat != null },
                    onChat = { chatSize = chatSize.next() },
                    cover = stream.cover,
                    onCover = onCover,
                )
                // Above the mic meter's row: on a small phone the meter reaches under the hint.
                // Polite live region: TalkBack reads a Go live warning (or any hint) when it shows (SWIRL-378).
                hint.note?.let { PreLiveNotePlate(it, onPreLiveAction, Modifier.align(Alignment.BottomEnd).then(overDrawer).padding(bottom = RAIL_HINT_BOTTOM + hintLift, end = 96.dp).semantics { liveRegion = LiveRegionMode.Polite }.then(switcherMark(SwitcherMark.HINT))) }
                // On a narrow screen the mic meter centres in the gap between the links plate and the rail
                // (SWIRL-366): the slot runs on past the right edge, so the audio sheet's scrim still covers the screen.
                Box(Modifier.matchParentSize().widenBy(if (maxWidth < NARROW_LIVE_WIDTH) MIC_GAP_SHIFT else 0.dp).then(cleanKeep(clean.on)).then(asleep)) { overlay() }
                LiveDrawer(drawer) {
                    val leave: (() -> Unit) -> () -> Unit = { go -> { drawer.slide(drawerScope, false); go() } }
                    if (workflows != null) WorkflowTiles(workflows, hint::show)
                    DrawerButtons(
                        phoneTools(
                            onSettings = leave(onOpenSettings),
                            onLock = { lockedByHand = true },
                            onToggleTorch = onToggleTorch.takeIf { torchSupported && state.cameraGranted },
                            torchOn = torchOn,
                            // At once a flash and a hint; the toast follows once it is saved (SWIRL-371).
                            onSnapshot = onSnapshot?.let { take -> { take(); snapshotFlashes++; hint.show("Saving snapshot…") } },
                            pip = pip,
                            cover = stream.cover,
                            onCover = onCover,
                            onDark = if (streaming) leave { dark = true } else null,
                            onEditLayout = onEditLayout?.let(leave),
                        ),
                        onSayWhy = hint::show,
                    )
                }
                LiveSheet(detailRows.takeIf { showLinks }, "Link details", onClose = { showLinks = false }, SheetAnchor.BottomStart) { LinkDetails(it, autoGrowDelayText(stream), canResetDelay(stream), onResetDelay) }
                scenes?.let { CloudObsScenesSheet(showScenes, state.cloudObs.state == CloudObsState.RUNNING, it, { showScenes = false }, hint::show) }
            }
            CleanTapCatcher(clean.on, clean.wake)
            LiveTouchLock(locked, onUnlock = {
                lockedByHand = false
                // Before live nothing auto-locks: a key kept from then would let the next stream start unlocked.
                if (stream.isLive) unlockedFor = streamKey
            }, dark = darkOn)
            if (darkOn) LiveDarkScreen(stream.streamingForUs ?: 0, onWake = { dark = false }) {
                LiveNoticeStack(banner, timedNotice, Modifier.align(Alignment.TopCenter).padding(top = LIVE_EDGE, start = 96.dp, end = 96.dp), swipeable = false)
            }
            phoneMessages?.let { LivePhoneMessage(it, locked) }
        }
    }
}

private const val NOT_UNLOCKED = Long.MIN_VALUE
private const val STARTING_STREAM = -1L

/** The gap between the links plate and the rail, from the screen's start and end. */
private val MIC_GAP_START = LIVE_EDGE + LINKS_PLATE_WIDTH + 8.dp
private val MIC_GAP_END = RAIL_WIDTH + LIVE_EDGE + 8.dp

/** How far the mic meter's slot runs past the right edge, so its centre is the gap's centre. */
private val MIC_GAP_SHIFT = MIC_GAP_START - MIC_GAP_END

/** Below this the centred mic meter (about 260 dp at font scale 1.3) reaches the links plate: 2 x [MIC_GAP_START] + 260, rounded up. */
internal val NARROW_LIVE_WIDTH = 760.dp

/** Measures the content [extra] wider than the slot, from the start; the slot keeps its size. */
private fun Modifier.widenBy(extra: Dp) = layout { measurable, constraints ->
    val px = extra.roundToPx()
    val content = measurable.measure(constraints.copy(minWidth = constraints.minWidth + px, maxWidth = constraints.maxWidth + px))
    layout(constraints.maxWidth, constraints.maxHeight) { content.placeRelative(0, 0) }
}
