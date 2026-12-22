package com.streamwizard.irl.ui.screens

import android.view.Surface
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.audio.MicDelaySettings
import com.streamwizard.irl.media.audio.MicDevice
import com.streamwizard.irl.media.audio.delayMsFor
import com.streamwizard.irl.media.audio.parseMicDelayMs
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkShares
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class StreamTestState(
    val permissionGranted: Boolean = false,
    val micGranted: Boolean = false,
    /** Android 13+: without it the streaming notification (and its Stop) is hidden; streaming works. */
    val notificationsGranted: Boolean = true,
    /** Debug builds: `host:port` to send to instead of the session's ingest; blank = none. */
    val ingestOverride: String = "",
    /** Debug builds: `host:port` for the cellular link only (SWIRL-35); blank = as the others. */
    val cellularOverride: String = "",
    /** Debug builds: manual link shares (SWIRL-212); live during a stream. */
    val linkShares: LinkShares = LinkShares(),
    /** Per-link limits (SWIRL-37); live during a stream. */
    val linkLimits: LinkLimits = LinkLimits(),
    val allowSoftware: Boolean = false,
    /** Debug builds: the native sender's frame timing trace for the next stream (SWIRL-194). */
    val frameTrace: Boolean = false,
    /** Where the trace files go while [frameTrace] is on. */
    val frameTraceDir: String? = null,
    /** Debug builds: the location log for the next stream (SWIRL-198). */
    val locationLog: Boolean = false,
    /** Where the location log goes while [locationLog] is on (the frame trace's directory). */
    val locationLogDir: String? = null,
    /** Debug builds: record the next stream on the phone (SWIRL-199). */
    val phoneRecording: Boolean = false,
    /** Where the recordings go while [phoneRecording] is on. */
    val phoneRecordingDir: String? = null,
    /** Where the phone records, why it does not, or why it ended early (SWIRL-199). */
    val phoneRecordingNote: String? = null,
    /** Debug builds: write the app log of the next stream to a file (SWIRL-200). */
    val appLog: Boolean = false,
    /** Where the app log files go while [appLog] is on (the frame trace's directory). */
    val appLogDir: String? = null,
    /** The microphone (SWIRL-197): the running capture's route, else the likely one; null if unknown. */
    val mic: MicDevice? = null,
    /** The "Mic delay (ms)" field for an external [mic]. */
    val micDelayText: String = "0",
    /** The delay saved for [mic], ms. */
    val micDelaySavedMs: Int = 0,
    /** Form validation on this screen; the stream's own messages are in [stream]. */
    val formMessage: String? = null,
    /** The process-wide stream ([StreamController]); it outlives this screen. */
    val stream: StreamState = StreamState(),
    /** How fresh the account token is (SWIRL-94); shown, never acted on by the stream. */
    val tokenHealth: TokenHealth = TokenHealth.Initializing,
) {
    val phase: StreamPhase get() = stream.phase

    val message: String? get() = formMessage ?: stream.message

    val canStart: Boolean
        get() = (phase == StreamPhase.IDLE || phase == StreamPhase.READY) && permissionGranted && stream.previewSize != null

    /** Signed out while the stream runs: the app stays here (no Login redirect) and shows a banner. */
    val signedOutBanner: Boolean get() = tokenHealth == TokenHealth.SignedOut
}

/**
 * Debug "Stream test" screen (SWIRL-18, SWIRL-98): form fields, permissions and the preview
 * surface; the stream itself belongs to [StreamController], so it keeps running when the app
 * goes to the background, the screen turns off, the preview surface goes or this screen is left.
 * Only Stop (here or in the notification) ends it, and reopening the screen shows it again.
 *
 * The stream key is passed through to the controller and never stored here (the controller keeps
 * it in memory with the session for session recovery, SWIRL-132). [onCleared] ends a session
 * that was fetched but never streamed; it does not stop a stream.
 */
class StreamTestViewModel(
    private val controller: StreamController,
    tokenHealth: StateFlow<TokenHealth>,
    private val allowIngestOverride: Boolean,
    /** Turns the frame timing trace on or off for the next sender; returns its directory when on. */
    private val frameTraceSwitch: (Boolean) -> String? = { null },
    /** The trace directory if it is already on (the screen was opened again). */
    initialFrameTraceDir: String? = null,
    /** Turns the location log on or off for the next stream; returns its directory when on. */
    private val locationLogSwitch: (Boolean) -> String? = { null },
    /** The location log directory if it is already on (the screen was opened again). */
    initialLocationLogDir: String? = null,
    /** Turns the phone recording on or off for the next stream; returns its directory when on. */
    private val phoneRecordingSwitch: (Boolean) -> String? = { null },
    /** The recordings' directory if it is already on (the screen was opened again). */
    initialPhoneRecordingDir: String? = null,
    /** The phone recording's note (SWIRL-199). */
    phoneRecordingNote: StateFlow<String?> = MutableStateFlow(null),
    /** Turns the app log file on or off for the next stream; returns its directory when on. */
    private val appLogSwitch: (Boolean) -> String? = { null },
    /** The app log directory if it is already on (the screen was opened again). */
    initialAppLogDir: String? = null,
    /** Debug: the saved ingest override ([com.streamwizard.irl.ui.screens.live.DevIngestOverride]), so the field shows what the live view will use. */
    initialIngestOverride: String = "",
    /** Debug: the saved cellular link override, prefilled like [initialIngestOverride]. */
    initialCellularOverride: String = "",
    /** The microphone to show (SWIRL-197, `activeMicFlow`). */
    activeMic: Flow<MicDevice?> = emptyFlow(),
    /** Per-device mic delay (SWIRL-197); null: no setting on this screen. */
    private val micDelays: MicDelaySettings? = null,
    /** Called right after a start with the overrides it used (debug: saved for the live view). */
    private val onStarted: (ingestOverride: String?, cellularOverride: String?) -> Unit = { _, _ -> },
) : ViewModel() {

    private val form = MutableStateFlow(
        StreamTestState(
            stream = controller.state.value,
            tokenHealth = tokenHealth.value,
            ingestOverride = initialIngestOverride,
            cellularOverride = initialCellularOverride,
            frameTrace = initialFrameTraceDir != null,
            frameTraceDir = initialFrameTraceDir,
            locationLog = initialLocationLogDir != null,
            locationLogDir = initialLocationLogDir,
            phoneRecording = initialPhoneRecordingDir != null,
            phoneRecordingDir = initialPhoneRecordingDir,
            phoneRecordingNote = phoneRecordingNote.value,
            appLog = initialAppLogDir != null,
            appLogDir = initialAppLogDir,
            linkShares = controller.linkShares?.let { LinkShares(enabled = true, shares = it) } ?: LinkShares(),
            linkLimits = controller.linkLimits,
        ),
    )

    val state: StateFlow<StreamTestState> =
        combine(form, controller.state, tokenHealth, phoneRecordingNote) { f, s, h, note ->
            f.copy(stream = s, tokenHealth = h, phoneRecordingNote = note)
        }.stateIn(viewModelScope, SharingStarted.Eagerly, form.value)

    init {
        controller.prepare()
        viewModelScope.launch {
            activeMic.collect { mic ->
                val ms = micDelays?.delayMsFor(mic) ?: 0
                form.update { it.copy(mic = mic, micDelaySavedMs = ms, micDelayText = ms.toString()) }
            }
        }
    }

    fun setMicDelayText(text: String) = form.update { it.copy(micDelayText = text.filter(Char::isDigit).take(3)) }

    /**
     * Saves the "Mic delay (ms)" field for the shown external mic (0..500). A running stream on
     * that mic applies it within a second, as a step (SWIRL-197).
     */
    fun saveMicDelay() {
        val f = form.value
        val key = f.mic?.key ?: return
        val ms = parseMicDelayMs(f.micDelayText) ?: return
        micDelays?.setDelayMs(key, ms) ?: return
        form.update { it.copy(micDelaySavedMs = ms, micDelayText = ms.toString()) }
    }

    fun onPermissionResult(camera: Boolean, mic: Boolean, notifications: Boolean) {
        form.update { it.copy(permissionGranted = camera, micGranted = mic, notificationsGranted = notifications) }
    }

    /**
     * The preview surface at the capture size, or null once destroyed: a running stream gets the
     * preview attached or detached (null blocks until the camera let go of the surface).
     */
    fun onPreviewSurface(newSurface: Surface?) {
        controller.setPreview(newSurface)
    }

    fun setAllowSoftware(allow: Boolean) = form.update { it.copy(allowSoftware = allow) }

    /** Debug: the frame timing trace for the senders started from now on (SWIRL-194). */
    fun setFrameTrace(on: Boolean) {
        val dir = frameTraceSwitch(on)
        form.update { it.copy(frameTrace = on, frameTraceDir = dir) }
    }

    /** Debug: the location log for the streams started from now on (SWIRL-198); the screen asks the permission first. */
    fun setLocationLog(on: Boolean) {
        val dir = locationLogSwitch(on)
        form.update { it.copy(locationLog = on && dir != null, locationLogDir = dir) }
    }

    /** Debug: record the streams started from now on on the phone (SWIRL-199). */
    fun setPhoneRecording(on: Boolean) {
        val dir = phoneRecordingSwitch(on)
        form.update { it.copy(phoneRecording = on && dir != null, phoneRecordingDir = dir) }
    }

    /** Debug: write the app log of the streams started from now on to a file (SWIRL-200). */
    fun setAppLog(on: Boolean) {
        val dir = appLogSwitch(on)
        form.update { it.copy(appLog = on && dir != null, appLogDir = dir) }
    }

    fun setIngestOverride(text: String) = form.update { it.copy(ingestOverride = text) }

    fun setCellularOverride(text: String) = form.update { it.copy(cellularOverride = text) }

    /** Debug: manual link shares on (the sliders' shares) or off (the failover), at once (SWIRL-212). */
    fun setManualLinkShares(on: Boolean) {
        form.update { it.copy(linkShares = it.linkShares.copy(enabled = on)) }
        applyLinkShares()
    }

    /** Debug: a slider moved; shown at once, sent by [applyLinkShares] when the drag ends. */
    fun setLinkShare(transport: LinkTransport, share: Int) = form.update { it.copy(linkShares = it.linkShares.with(transport, share)) }

    /** Debug: the shown shares to the stream (while they are off: the automatic split stays). */
    fun applyLinkShares() = controller.setLinkShares(form.value.linkShares.wanted())

    /** A "Max share" slider moved (SWIRL-37); shown at once, sent by [applyLinkLimits] when the drag ends. */
    fun setLinkLimit(transport: LinkTransport, limit: Int) = form.update { it.copy(linkLimits = it.linkLimits.with(transport, limit)) }

    /** The "keep the limit" switch (SWIRL-37), at once. */
    fun setKeepLinkLimit(on: Boolean) {
        form.update { it.copy(linkLimits = it.linkLimits.copy(whenAlone = if (on) WhenAlone.KEEP_LIMIT else WhenAlone.USE_FULLY)) }
        applyLinkLimits()
    }

    /** The shown limits to the stream. */
    fun applyLinkLimits() = controller.setLinkLimits(form.value.linkLimits)

    /** Creates a session with the account's ingest key (SWIRL-400), ending an unused earlier one. */
    fun getSession() {
        form.update { it.copy(formMessage = null) }
        controller.getSession()
    }

    /** Starts streaming; the controller creates a session first when there is no unused one. */
    fun start() {
        val st = state.value
        if (!st.canStart) return
        val endpointOverride = st.ingestOverride.takeIf { allowIngestOverride && it.isNotBlank() }?.let { text ->
            parseIngestOverride(text) ?: run {
                form.update { it.copy(formMessage = "Ingest override must be host:port") }
                return
            }
        }
        val cellularOverride = st.cellularOverride.takeIf { allowIngestOverride && it.isNotBlank() }?.let { text ->
            parseIngestOverride(text) ?: run {
                form.update { it.copy(formMessage = "Cellular ingest override must be host:port") }
                return
            }
        }
        form.update { it.copy(formMessage = null) }
        controller.start(endpointOverride, st.allowSoftware, withAudio = st.micGranted, cellularOverride = cellularOverride)
        onStarted(st.ingestOverride.takeIf { endpointOverride != null }, st.cellularOverride.takeIf { cellularOverride != null })
    }

    fun stop() = controller.stop()

    /** Microphone mute (SWIRL-114); the controller keeps the state across session switches. */
    fun toggleMute() = controller.toggleMicMuted()

    /** The streamer's maximum video bitrate (SWIRL-118): saved, and applied at once while live. */
    fun setMaxBitrate(kbps: Int) = controller.setMaxBitrate(kbps)

    override fun onCleared() {
        controller.discardUnusedSession()
    }
}
