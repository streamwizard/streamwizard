package com.streamwizard.irl.ui.screens.live

import android.view.Surface
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.AvailableNetworks
import com.streamwizard.irl.net.ChannelInfo
import com.streamwizard.irl.net.ChannelInfoSource
import com.streamwizard.irl.net.CloudObsStartResult
import com.streamwizard.irl.net.HotspotPeerProbe
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.RadioReport
import com.streamwizard.irl.net.polled
import com.streamwizard.irl.net.relay.RelayStatus
import com.streamwizard.irl.overlay.OverlayLayouts
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayScene
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.stream.micLevel
import com.streamwizard.irl.stream.resetDelay
import com.streamwizard.irl.stream.setMicGainDb
import com.streamwizard.irl.stream.setNoiseReduction
import com.streamwizard.irl.stream.startPreview
import com.streamwizard.irl.stream.stopPreview
import com.streamwizard.irl.stream.streamHere
import com.streamwizard.irl.stream.toggleStreamCover
import com.streamwizard.irl.ui.screens.live.canvas.LayoutCanvasControl
import com.streamwizard.irl.ui.screens.settings.OverlayEditor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Cloud OBS changes in seconds (start, stop); a quarter minute keeps the chip near it without loading the rest-api. */
internal const val CLOUD_OBS_REFRESH_MS = 15_000L

data class LiveState(
    val stream: StreamState = StreamState(),
    val cameraGranted: Boolean = false,
    val micGranted: Boolean = false,
    /** The account's ingest keys (SWIRL-400); null: not checked yet. */
    val keyStatus: KeyStatus? = null,
    /** Validated network kinds while the screen shows before live (SWIRL-318); null: unknown. */
    val networks: Set<LinkKind>? = null,
    /** Cellular is parked by Android but mobile data is on (see [AvailableNetworks.cellularStandby]). */
    val cellularStandby: Boolean = false,
    /** Twitch viewers and title while streaming (SWIRL-120); null: not live, unknown, or not asked. */
    val channel: ChannelInfo? = null,
    /** The account's Cloud OBS while the screen shows (SWIRL-414/415). */
    val cloudObs: CloudObsView = CloudObsView(),
    /** Carrier lines per link and "Wi-Fi via phone 2" (SWIRL-43); empty while unknown. */
    val radios: Map<LinkKind, LinkRadio> = emptyMap(),
) {
    val idle: Boolean get() = stream.phase == StreamPhase.IDLE || stream.phase == StreamPhase.READY

    val canGoLive: Boolean get() = idle && cameraGranted && (keyStatus == KeyStatus.READY || keyStatus == KeyStatus.UNKNOWN) && stream.previewSize != null

    /**
     * The mic button's "has a mic": granted, and while live the running stream started with it
     * (a run without the mic says why in [PipelineSnapshot.audioOffReason]); a grant mid-stream
     * counts from the next stream (SWIRL-371).
     */
    val micInStream: Boolean get() = micGranted && !(stream.isLive && stream.pipeline?.audioOffReason != null)
}

/**
 * The live view (SWIRL-289): the process-wide stream ([StreamController]). Go live uses the
 * account's ingest key (SWIRL-400): the server picks it, or the one saved in the Network tab.
 */
class LiveViewModel(
    private val controller: StreamController,
    /** The account's keys against the saved pick (`keyStatus` over `LiveSessionApi.keys`). */
    private val loadKeyStatus: suspend () -> KeyStatus,
    /** Watched only while the screen shows: the pre-live links plate. */
    private val networks: AvailableNetworks,
    /** Debug builds: Stream test's ingest override ([DevIngestOverride]); null = the session's address. */
    private val endpointOverride: () -> IngestEndpoint? = { null },
    /** Debug builds: Stream test's cellular link override (SWIRL-138); null = the same ingest as Wi-Fi. */
    private val cellularOverride: () -> IngestEndpoint? = { null },
    /** Viewers and title (SWIRL-120); a fake in debug builds until the real source exists. */
    channelInfo: ChannelInfoSource = ChannelInfoSource.NONE,
    /** The account's Cloud OBS (SWIRL-414/415), shared with Home. */
    private val cloudObs: CloudObsControl = CloudObsControl({ null }, { CloudObsStartResult.Failed }, CoroutineScope(Dispatchers.Main)),
    /** The relay phone's STATUS for the relay link's row (SWIRL-72). */
    relay: StateFlow<RelayStatus?> = MutableStateFlow(null),
    /** Hotspot helper query and own carrier (SWIRL-43); runs only while the screen shows. Null: none. */
    private val radioProbe: HotspotPeerProbe? = null,
    /** Web overlays (SWIRL-62), their saved layouts (SWIRL-65) and `OverlayScenes.list`, for the layout canvas. */
    overlays: OverlayPrefs = OverlayPrefs.inMemory(),
    layouts: OverlayLayouts = OverlayLayouts.inMemory(overlays),
    loadScenes: suspend () -> List<OverlayScene> = { emptyList() },
) : ViewModel() {

    private val form = MutableStateFlow(LiveState(stream = controller.state.value))

    /** The screen is started (lifecycle STARTED): camera and mic run before live too (SWIRL-318). */
    private val visible = MutableStateFlow(false)

    /** Asked only while streaming with the screen shown. */
    private val channel = channelInfo.polled(combine(controller.state, visible) { s, v -> v && s.phase == StreamPhase.STREAMING })

    val state: StateFlow<LiveState> = combine(
        combine(form, controller.state, networks.kinds, networks.cellularStandby, channel) { f, s, k, standby, c ->
            f.copy(stream = s, networks = k, cellularStandby = standby, channel = c)
        },
        cloudObs.view,
        radioProbe?.report ?: MutableStateFlow(RadioReport()),
        relay,
    ) { f, obs, radio, r -> f.copy(cloudObs = obs, radios = linkRadios(radio) + relayRadio(r)) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, form.value)

    /** The layout canvas (SWIRL-65): a second overlay editor on the same saved list, never while live. */
    val layoutCanvas = LayoutCanvasControl(
        OverlayEditor(overlays, loadScenes, viewModelScope, BuildConfig.OVERLAY_URL, BuildConfig.DEBUG),
        layouts,
        overlays,
        isLive = { controller.state.value.isLive },
        overlayInPreview = controller.pipeline::setOverlayInPreview,
    )

    init {
        controller.prepare()
        // A stream started anywhere (also not from this screen) closes the canvas.
        viewModelScope.launch { controller.state.collect { if (it.isLive) layoutCanvas.close() } }
    }

    /** Each time the screen shows: a key may have been picked in Settings or made on the website meanwhile. */
    private var keyStatusJob: Job? = null

    fun refreshKeyStatus() {
        keyStatusJob?.cancel()
        keyStatusJob = viewModelScope.launch {
            val status = loadKeyStatus()
            form.update { it.copy(keyStatus = status) }
        }
    }

    fun onPermissionResult(camera: Boolean, mic: Boolean) {
        form.update { it.copy(cameraGranted = camera, micGranted = mic) }
        updatePreview()
    }

    /**
     * [keepCamera]: hidden by a screen on top (settings) while the app stays in front; the camera
     * keeps running so coming back shows it at once (SWIRL-402). [onCleared] or the app's stop ends it.
     */
    fun onVisible(visible: Boolean, keepCamera: Boolean = false) {
        this.visible.value = visible
        if (visible || !keepCamera) updatePreview()
        if (visible) networks.start() else networks.stop()
        // Asked at once each time the screen shows, then every CLOUD_OBS_REFRESH_MS, before live and while live.
        cloudObsJob?.cancel()
        cloudObsJob = if (visible) viewModelScope.launch { cloudObs.poll() } else null
        // The old run ends (unregisters, clears) before a new one starts.
        val prev = radioJob?.also { it.cancel() }
        // Hidden: keep the cancelled run, which may still block in a query, so the next show joins it.
        // NonCancellable: a run cancelled while it waits still waits, so the runs stay in a chain.
        radioJob = if (visible) radioProbe?.let { p -> viewModelScope.launch { withContext(NonCancellable) { prev?.join() }; p.run() } } else prev
    }

    private var cloudObsJob: Job? = null
    private var radioJob: Job? = null

    /** The "OBS off" chip's tap (SWIRL-415). */
    fun startCloudObs() {
        cloudObs.start()
    }

    fun cloudObsErrorShown() = cloudObs.errorShown()

    private fun updatePreview() {
        val f = form.value
        if (visible.value && f.cameraGranted) controller.startPreview(withAudio = f.micGranted) else controller.stopPreview()
    }

    /** The surface this screen gave the controller; only that one is cleared again. */
    private var ownSurface: Surface? = null

    fun onPreviewSurface(surface: Surface?) {
        if (surface != null) {
            ownSurface = surface
            controller.setPreview(surface)
        } else {
            ownSurface?.let(controller::clearPreview)
            ownSurface = null
        }
    }

    fun goLive() {
        val st = state.value
        if (!st.canGoLive) return
        controller.start(
            endpointOverride = endpointOverride(),
            allowSoftware = false,
            withAudio = st.micGranted,
            cellularOverride = cellularOverride(),
        )
        // A start that ends idle may be the server's no_key / key_required: the note follows the account again.
        viewModelScope.launch {
            val settled = controller.state.first { it.phase != StreamPhase.STARTING }
            if (settled.phase != StreamPhase.STREAMING) refreshKeyStatus()
        }
    }

    fun stop() = controller.stop()

    fun toggleMute() = controller.toggleMicMuted()

    /** The rail's Privacy screen / Starting soon buttons (SWIRL-379). */
    fun toggleCover(tapped: StreamCover) = controller.toggleStreamCover(tapped)

    /** The link sheet's "Back to normal delay" (SWIRL-391). */
    fun resetDelay() = controller.resetDelay()

    /** The live-on-another-phone banner's "Stream here instead" (SW-882). */
    fun streamHere() = controller.streamHere()

    /** Mic level, gain and noise reduction (SWIRL-116). */
    val audio = LiveAudioActions(
        level = { controller.micLevel() },
        setGainDb = { controller.setMicGainDb(it) },
        setNoiseReduction = { controller.setNoiseReduction(it) },
        micChoiceChanged = ::updatePreview,
    )

    override fun onCleared() {
        layoutCanvas.close() // the preview gets the stream overlays back
        networks.stop()
        controller.stopPreview() // a camera kept for a screen on top (SWIRL-402) ends with the live view
        controller.discardUnusedSession()
    }
}
