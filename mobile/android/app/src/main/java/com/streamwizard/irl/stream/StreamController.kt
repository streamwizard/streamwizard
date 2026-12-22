package com.streamwizard.irl.stream

import android.util.Log
import android.view.Surface
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.VideoEncoderControl
import com.streamwizard.irl.media.audio.InMemoryMicChoiceSettings
import com.streamwizard.irl.media.audio.InMemoryMicProcessingStore
import com.streamwizard.irl.media.audio.MicChoiceSettings
import com.streamwizard.irl.media.audio.MicProcessingStore
import com.streamwizard.irl.media.camera.CameraAvailability
import com.streamwizard.irl.media.camera.NoCameraAvailability
import com.streamwizard.irl.net.AlwaysUsableNetwork
import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.EndSessionResult
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LinkEndpoints
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetTest
import com.streamwizard.irl.net.NetworkMonitor
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.UdpEchoPinger
import com.streamwizard.irl.settings.AudioBitrateStore
import com.streamwizard.irl.settings.InMemoryAudioBitrate
import com.streamwizard.irl.settings.InMemoryIngestRegions
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.IngestRegionStore
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.StreamSettingsStore
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.autoGrowMaxMs
import com.streamwizard.irl.settings.createSessionIn
import java.time.Instant
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Owns the one stream of the process (SWIRL-98): stream key → session → camera + microphone
 * pipeline → [ProtocolSink] → [ProtocolUplink] (Rust sender) → ingest. A process-wide singleton
 * (`AppContainer`), so a stream outlives its screen: the debug Stream test screen only forwards
 * to it, and reopening the screen shows the running stream. `StreamingService` keeps the process
 * in the foreground while [StreamState.needsForeground] holds and offers Stop in its notification.
 *
 * Threads: public calls and state changes run on the main thread ([scope] must be confined to
 * it); pipeline and uplink calls that block (camera, codecs, `nativeDestroy`) run on one control
 * thread ([control]); `nativeCreate` runs on [ProtocolUplink]'s create context (Dispatchers.IO).
 * [setPreview] with null blocks the caller until the camera has let go of the surface.
 *
 * Stop order (control thread): no more frames to the sink, pipeline off, rest of the merger out,
 * sender destroyed; only then (and after a sender that was still being created is destroyed) the
 * session is ended on the server with [endSessionWithRetry]. A session secret starts at most one
 * sender ([LiveSession.takeSecret] in [ProtocolUplink.start]).
 *
 * Session recovery (SWIRL-132): while streaming, [SessionRecovery] decides on every refresh tick
 * whether the ingest stopped answering for good; then [switchSession] gets a new session with
 * the stream key (held in memory for the stream only), stops the old sender and starts a new one,
 * while camera, microphone and encoders keep running. Only Stop ends a stream.
 *
 * Session renewal (SWIRL-140): on the same refresh tick, after recovery, [SessionRenewal] decides
 * when the current session is renewed in place ([LiveSessionClient.renewSession], bounded by
 * [RENEW_TIMEOUT_MS]): timed from the monotonic time of the session's latest answer and its
 * `expires_in` (or, from an older rest-api, `expires_at` against [wallClock] at the answer), only
 * while the sender is connected and no switch runs. A renewal only moves the session's expiry:
 * the sender, keys and pipeline are not touched. Only the developer Stream test screen shows it.
 *
 * Bitrate (SWIRL-38): the video encoder starts at [BitrateLimits.START_KBPS] (at most the
 * streamer's maximum) and the sender with the same start; the ingest's targets (and the sender's
 * own fallback) then set it through the uplink. A session switch leaves the encoder alone and
 * starts the new sender from the encoder's current bitrate, which it keeps until the new
 * session's first target. The streamer's maximum (SWIRL-118, [setMaxBitrate]) is saved in
 * [settings] and caps every target on the phone ([ProtocolUplink.setStreamerMax]); a change while
 * live reaches the encoder at once.
 *
 * Media failures (SWIRL-123): on every refresh tick while streaming, a [MediaWatchdog] reads
 * [StreamingPipeline.health] and asks for video or audio restarts (with backoff), which run on the
 * control thread; [StreamState.media] carries the result, and the status line puts a video
 * failure before session recovery and the sender state. While streaming, [cameraAvailability]
 * reports cameras that become free (SWIRL-168); one the pipeline's video wants
 * ([StreamingPipeline.isVideoCamera], asked at the report, so after a switch the new camera)
 * goes to the watchdog, and a video restart it makes due runs at once instead of after its
 * backoff. The reports reach [scope] (main), and one from a stopped stream is dropped.
 * While video is known failed ([MediaWatchdog.videoDown], SWIRL-169) the sink's video lane is
 * inactive, so audio is not held for video that will not come; a video restart makes it active
 * again before it runs. A camera switch's pause is no failure and leaves it alone.
 *
 * Mute (SWIRL-114): [setMicMuted] flips the pipeline's mute switch; the microphone keeps running
 * and the stream carries encoded silence. The state is the controller's, not the session's, so it
 * survives session switches and later streams.
 *
 * Pre-live (SWIRL-318, StreamControllerPreview.kt): while the live screen shows, [startPreview]
 * runs camera and microphone with no sink; a start made the same way adds its sink to that run
 * (no camera reopen), and Stop leaves it running until [stopPreview].
 */
class StreamController(
    internal val pipeline: StreamingPipeline,
    internal val api: LiveSessionClient,
    private val foreground: StreamForeground,
    internal val scope: CoroutineScope,
    internal val control: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "swirl-stream-control") },
    internal val newUplink: (VideoEncoderControl) -> ProtocolUplink = { ProtocolUplink(it) },
    internal val clockUs: () -> Long = CaptureClock::nowUs,
    internal val log: (String) -> Unit = { Log.i(TAG, it) },
    internal val endAttempts: Int = END_ATTEMPTS,
    internal val endRetryDelayMs: Long = END_RETRY_DELAY_MS,
    /** The phone's networks for session recovery; watched only while streaming. */
    internal val network: NetworkMonitor = AlwaysUsableNetwork(),
    /**
     * The stream's links (SWIRL-35): Wi-Fi and cellular at once, kept up from [start] to [stop];
     * null: one unbound link on the default network (the behaviour before SWIRL-35).
     */
    internal val links: LinkManager? = null,
    /** Account token health (SWIRL-94): un-pauses recovery after a not-signed-in request. */
    internal val tokenHealth: StateFlow<TokenHealth> = MutableStateFlow(TokenHealth.Initializing),
    /** The streamer's saved stream settings (SWIRL-118); read once here. */
    private val settings: StreamSettingsStore = InMemoryStreamSettings(),
    /** The ingest server choice (SWIRL-313), read when a stream starts (a switch keeps its session's region). */
    private val regions: IngestRegionStore = InMemoryIngestRegions(),
    /** Cameras becoming free (SWIRL-168); watched only while streaming. */
    internal val cameraAvailability: CameraAvailability = NoCameraAvailability,
    /** Wall clock, only for a create answer without `expires_in` (SWIRL-140; an older rest-api). */
    internal val wallClock: () -> Instant = Instant::now,
    /**
     * Called on the control thread right after the pipeline started, with the stream's highest
     * video bitrate (the streamer's maximum), bps: the debug phone recording (SWIRL-199,
     * [PhoneStreamRecorder]). It must not throw into the stream; a failure is logged and ignored.
     */
    internal val onPipelineStarted: (maxVideoBps: Int) -> Unit = {},
    /** Control thread, when a stream leaves the pipeline (it may keep running pre-live): ends the phone recording. */
    internal val onLiveEnded: () -> Unit = {},
    /** Mic gain and noise reduction (SWIRL-116, [setMicGainDb], [setNoiseReduction]); read once here. */
    internal val micProcessingStore: MicProcessingStore = InMemoryMicProcessingStore(),
    /** The AAC bitrate the pipeline reads at each run's start (SWIRL-312): a change means a new run, not a reuse. */
    internal val audioBitrate: AudioBitrateStore = InMemoryAudioBitrate(),
    /** The saved mic choice: part of a run, so a pre-live run picks up a new choice (SWIRL-318). */
    internal val micChoices: MicChoiceSettings = InMemoryMicChoiceSettings(),
    /** Privacy on across a restart (SWIRL-441): read once here, written on every change. */
    internal val privacyStore: PrivacyStore = InMemoryPrivacyStore(),
    /** The privacy scene setting now (SWIRL-441), for the ingest. */
    privacyScene: () -> String? = { null },
) {
    internal val controlDispatcher = control.asCoroutineDispatcher()

    internal val _state = MutableStateFlow(
        StreamState(maxBitrateKbps = MaxVideoBitrate.normalize(settings.loadMaxBitrateKbps()), videoFormat = settings.loadVideoFormat(), micProcessing = micProcessingStore.load())
            .withSavedPrivacy(privacyStore.on, pipeline),
    )
    val state: StateFlow<StreamState> = _state.asStateFlow()

    /**
     * One streaming attempt on one session: everything [teardown] must undo. The session's key id
     * ([LiveSession.keyId]) and [endpointOverride] carry over to the next session on a switch.
     * [answer] is when the session's create answer came, for its renewal (SWIRL-140).
     */
    internal class Stream(
        val session: LiveSession,
        val uplink: ProtocolUplink,
        val sink: ProtocolSink,
        val endpointOverride: IngestEndpoint?,
        val answer: SessionAnswer,
        /** Debug: the ingest of the cellular link (SWIRL-35); carries over like [endpointOverride]. */
        val cellularOverride: IngestEndpoint? = null,
    )

    /** A create answer at [atMs] (monotonic, [clockUs]) whose session expires [expiresInS] after it. */
    internal class SessionAnswer(val atMs: Long, val expiresInS: Long)

    // Main thread only.
    private var prepared = false
    private var session: LiveSession? = null

    /** When [session]'s create answer came (SWIRL-140). */
    private var sessionAnswer: SessionAnswer? = null
    internal var stream: Stream? = null
    private var startJob: Job? = null
    internal var refreshJob: Job? = null
    internal var switchJob: Job? = null

    /** The stream [switchJob] replaces, until it made the new one current. */
    internal var switchingFrom: Stream? = null
    private var audioActive: Boolean? = null

    /** The video lane of the current stream's sink (SWIRL-169); every new sink gets it. */
    internal var videoLaneActive = true
    internal val recovery = SessionRecovery()
    internal val renewal = SessionRenewal()

    /** The renew request in flight, if any (SWIRL-140). */
    internal var renewJob: Job? = null
    internal val watchdog = MediaWatchdog()
    internal val privacyBackup = PrivacyBackup(privacyScene)

    /** The debug bad-connection test (SWIRL-493, StreamControllerNetTest.kt); set with [setNetTest]. */
    internal val netTest = MutableStateFlow(NetTest.NORMAL)

    /** Counts camera availability watches; a report of an older one (stopped) is dropped. */
    internal var cameraWatch = 0

    // Control thread only.
    internal var preview: Surface? = null
    internal var pipelineRunning = false
    internal var pipelineRun: PipelineRun? = null

    /** A stream's sink is on the pipeline (start to teardown). */
    internal var pipelineLive = false

    /** The live screen wants the camera ([startPreview]); main thread writes, control thread reads. */
    @Volatile internal var previewWanted = false

    /** Reads the camera plan once (on the control thread) for [StreamState.previewSize]. */
    fun prepare() {
        if (prepared) return
        prepared = true
        val format = _state.value.videoFormat
        control.execute {
            pipeline.setVideoFormat(format)
            val plan = pipeline.prepare()
            val snapshot = pipeline.snapshot()
            _state.update { it.copy(previewSize = plan?.size, pipeline = snapshot ?: it.pipeline) }
        }
    }

    /**
     * The preview surface at the capture size, or null once it is destroyed. A running stream
     * keeps going either way; null blocks until the camera no longer writes to the old surface.
     */
    fun setPreview(surface: Surface?) {
        if (surface != null) {
            control.execute {
                preview = surface
                if (pipelineRunning) pipeline.attachPreview(surface)
            }
            return
        }
        detachPreview(only = null)
    }

    /**
     * Like `setPreview(null)`, but only while [surface] is still the preview: another screen may
     * have set its own surface since (SWIRL-289), which must stay.
     */
    fun clearPreview(surface: Surface) = detachPreview(only = surface)

    private fun detachPreview(only: Surface?) {
        val task = control.submit {
            if (only != null && preview !== only) return@submit
            preview = null
            if (pipelineRunning) pipeline.detachPreview()
        }
        try {
            task.get(DETACH_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (e: Exception) {
            log("preview detach did not finish: ${e.javaClass.simpleName}")
        }
    }

    /** Creates a session with the saved ingest key (SWIRL-400), ending an unused earlier one. */
    fun getSession() {
        val phase = _state.value.phase
        if (phase != StreamPhase.IDLE && phase != StreamPhase.READY) return
        discardUnusedSession()
        _state.update { it.copy(phase = StreamPhase.GETTING_SESSION, message = null) }
        scope.launch {
            val s = createSession()
            _state.update { it.copy(phase = if (s != null) StreamPhase.READY else StreamPhase.IDLE) }
        }
    }

    /**
     * Starts streaming: the foreground service first (while the app is in front), then a session
     * (the unused one, else a new one with the saved ingest key), the sender and the pipeline.
     * Ignored unless idle or ready.
     */
    fun start(
        endpointOverride: IngestEndpoint?,
        allowSoftware: Boolean,
        withAudio: Boolean,
        cellularOverride: IngestEndpoint? = null,
    ) {
        val phase = _state.value.phase
        if (phase != StreamPhase.IDLE && phase != StreamPhase.READY) return
        _state.update { it.copy(phase = StreamPhase.STARTING, message = null) }
        resetNetTest()
        foreground.start()?.let { why ->
            log("foreground service did not start: $why")
            _state.update { it.copy(phase = idlePhase(), message = why) }
            return
        }
        // The networks come up while the session is created.
        links?.start()
        startJob = scope.launch {
            val s = session?.takeIf { it.usableFor(regions.loadStreamDelayMs(), regions.loadKeyId(), regions.autoGrowMaxMs()) } ?: createSession()
            if (s == null) {
                links?.stop()
                _state.update { it.copy(phase = idlePhase()) }
                return@launch
            }
            val endpoints = LinkEndpoints(endpointOverride ?: s.ingest.first(), cellularOverride)
            val endpoint = endpoints.default
            val firstLink = links?.awaitFirstLink(endpoints)
            val uplink = newUplink(pipeline)
            val sink = ProtocolSink(uplink, clockUs = clockUs)
            val current = Stream(s, uplink, sink, endpointOverride, sessionAnswer ?: answerFor(s), cellularOverride)
            stream = current
            session = null
            sessionAnswer = null
            audioActive = null
            // A new sink starts with both lanes active; so does a new stream's watchdog.
            videoLaneActive = true
            _state.update {
                it.copy(
                    session = s.info(),
                    target = endpoint,
                    uplink = uplink.status.value,
                    senderStats = null,
                    // The last stream's links and losses must not show on this one (SWIRL-119).
                    links = emptyList(),
                    framesLostBefore = 0,
                    senderSwitched = false,
                    sink = null,
                    recovery = RecoveryState.NONE,
                    sessionSwitches = 0,
                    sessionRequestsFailed = 0,
                    recoveryMessage = null,
                    media = MediaHealth.OK,
                    videoRestarts = 0,
                    audioRestarts = 0,
                    renewal = RenewalState.IDLE,
                    sessionRenewals = 0,
                    sessionRenewFailures = 0,
                    nextRenewalAtUs = null,
                    renewalMessage = null,
                )
            }
            watchdog.reset()
            startRefresh()
            log("session ${s.sessionId}: sending to ${endpoint.logText()}, ${s.latencyText()}")
            // The maximum as it is now (under a power cap); later changes go to `stream`, which is this one already.
            val maxKbps = _state.value.videoMaxKbps
            uplink.setStreamerMax(maxKbps)
            val startKbps = BitrateLimits.startKbps(maxKbps)
            if (!uplink.start(s, endpoint, startKbps, firstLink)) {
                if (stream === current) stop(uplink.status.value.error ?: "Sender did not start")
                return@launch
            }
            privacyUplinkStarted(uplink)
            firstLink?.let { link ->
                log("session ${s.sessionId}: first link $link")
                links?.attach(uplink, link, endpoints)
            }
            withContext(controlDispatcher) { startLivePipeline(sink, startKbps, allowSoftware, withAudio) }
            if (stream === current) {
                val now = clockUs()
                recovery.reset(now / 1_000)
                renewal.start(current.answer.atMs, s.sessionId, current.answer.expiresInS)
                network.start()
                _state.update { it.copy(phase = StreamPhase.STREAMING, streamingSinceUs = now) }
                startCameraWatch()
            }
        }
    }

    /**
     * Stops the stream (screen or notification Stop, or a failure with [message]). Returns at
     * once; teardown runs on the control thread and the session end after it.
     */
    fun stop(message: String? = null) {
        // First: the session end must leave before the networks are released (SWIRL-137).
        stream?.uplink?.end()
        resetNetTest()
        val job = startJob
        startJob = null
        job?.cancel()
        // A session switch is not cancelled: after its next step it sees that the stream is gone
        // and wipes and ends a session it got. Once it has made the new session's stream current,
        // that stream is torn down here, and its session ended after the switch job (which may be
        // in nativeCreate) is done.
        val current = stream
        val switch = switchJob.takeIf { current != null && current !== switchingFrom }
        switchJob = null
        switchingFrom = null
        // A renewal is pointless now: the session is ended (or revoked) after the teardown.
        renewJob?.cancel()
        renewJob = null
        renewal.clear()
        network.stop()
        links?.stop()
        stopCameraWatch()
        stream = null
        if (current == null) {
            // Stopped while the session was still being created (or nothing ran).
            _state.update {
                it.copy(
                    phase = if (it.phase == StreamPhase.STARTING) idlePhase() else it.phase,
                    message = message ?: it.message,
                )
            }
            return
        }
        _state.update { it.copy(phase = StreamPhase.STOPPING, message = message, endingSessions = it.endingSessions + 1) }
        val sessionId = current.session.sessionId
        scope.launch {
            try {
                withContext(controlDispatcher) { teardown(current) }
                // A sender still in nativeCreate is destroyed as soon as it exists; wait for that.
                job?.join()
                switch?.join()
                // The live screen's preview keeps its refresh.
                if (!previewWanted) refreshJob?.cancel()
                _state.update {
                    it.copy(
                        phase = idlePhase(),
                        session = null,
                        pipeline = pipeline.snapshot() ?: it.pipeline,
                        uplink = current.uplink.status.value,
                        senderStats = current.uplink.stats.value ?: it.senderStats,
                        sink = current.sink.snapshot(),
                        streamingSinceUs = null,
                        nowUs = clockUs(),
                        recovery = RecoveryState.NONE,
                        media = MediaHealth.OK,
                        renewal = RenewalState.IDLE,
                        nextRenewalAtUs = null,
                    )
                }
                current.session.wipe()
                // Only now: the sender is destroyed and its last frames are out.
                val ended = endSessionWithRetry(sessionId, api::endSession, endAttempts, endRetryDelayMs, log)
                log("session $sessionId ${if (ended == EndSessionResult.Ended) "ended" else "could not be ended on the server"}")
            } finally {
                _state.update { it.copy(endingSessions = it.endingSessions - 1) }
            }
        }
    }

    /**
     * Mutes or unmutes the microphone (SWIRL-114; screen, notification, headset key). Works in
     * every phase: set before Start, the stream starts muted. Main thread; the pipeline switch is
     * thread-safe and takes effect for the next audio chunk encoded (about 21 ms), with no gap.
     */
    fun setMicMuted(muted: Boolean) {
        if (_state.value.micMuted == muted) return
        pipeline.setMicMuted(muted)
        _state.update { it.copy(micMuted = muted) }
        log(if (muted) "microphone muted" else "microphone unmuted")
    }

    fun toggleMicMuted() = setMicMuted(!_state.value.micMuted)

    /**
     * The streamer's maximum video bitrate (SWIRL-118), one of [MaxVideoBitrate.STEPS_KBPS]
     * (anything else is ignored). Saved at once; while live it caps the encoder now (lower) or
     * lets it rise to the ingest's target (higher), through `setParameters` only: no reconnect,
     * no encoder restart. Main thread.
     */
    fun setMaxBitrate(kbps: Int) {
        if (kbps !in MaxVideoBitrate.STEPS_KBPS || _state.value.maxBitrateKbps == kbps) return
        settings.saveMaxBitrateKbps(kbps)
        _state.update { it.copy(maxBitrateKbps = kbps) }
        stream?.uplink?.setStreamerMax(_state.value.videoMaxKbps)
        log("maximum video bitrate $kbps kbit/s${if (stream != null) " (live)" else ""}")
    }

    /** Video format (SWIRL-117): saved at once, used from the next start, never live. Main thread. */
    fun setVideoFormat(format: VideoFormat) {
        if (_state.value.videoFormat == format) return
        settings.saveVideoFormat(format)
        _state.update { it.copy(videoFormat = format) }
        log("video format $format${if (stream != null) " (from the next start)" else ""}")
    }

    /**
     * Debug: manual link shares (SWIRL-212, [LinkManager.setShares]) for the running stream, at
     * once, and the later ones; null = the automatic split (the default). Any thread.
     */
    fun setLinkShares(shares: Map<LinkTransport, Int>?) {
        links?.setShares(shares)
    }

    /** The manual link shares in force (null: the automatic split, or no link manager). */
    val linkShares: Map<LinkTransport, Int>? get() = links?.shares?.value

    /**
     * Per-link limits (SWIRL-37, [LinkManager.setLimits]) for the running stream, at once, and
     * the later ones; saved in [settings]. Any thread.
     */
    fun setLinkLimits(limits: LinkLimits) {
        links?.setLimits(limits)
        settings.saveLinkLimits(limits)
    }

    /** The per-link limits in force (the defaults without a link manager). */
    val linkLimits: LinkLimits get() = links?.limits?.value ?: LinkLimits()

    /** Ends a session that was created but never streamed (leaving the screen, a new Get session). */
    fun discardUnusedSession() {
        if (_state.value.phase == StreamPhase.STARTING) return // start is about to use it
        val s = session ?: return
        session = null
        sessionAnswer = null
        s.wipe()
        _state.update { it.copy(session = null, phase = if (it.phase == StreamPhase.READY) StreamPhase.IDLE else it.phase) }
        scope.launch { endSessionWithRetry(s.sessionId, api::endSession, endAttempts, endRetryDelayMs, log) }
    }

    private suspend fun createSession(): LiveSession? {
        val result = api.createSessionIn(regions, links?.regionPinger() ?: UdpEchoPinger())
        if (result !is LiveSessionResult.Success) {
            _state.update { it.copy(message = describeSessionResult(result)) }
            return null
        }
        val s = result.session
        val answer = answerFor(s)
        if (!currentCoroutineContext().isActive) {
            // Stopped while the call ran: nobody will use it.
            s.wipe()
            scope.launch { endSessionWithRetry(s.sessionId, api::endSession, endAttempts, endRetryDelayMs, log) }
            return null
        }
        session = s
        sessionAnswer = answer
        _state.update { it.copy(session = s.info()) }
        return s
    }

    private fun idlePhase(): StreamPhase = if (session?.isSpent == false) StreamPhase.READY else StreamPhase.IDLE

    internal fun startRefresh() {
        if (refreshJob?.isActive == true) return
        refreshJob = scope.launch {
            while (isActive) {
                refresh()
                delay(REFRESH_MS)
            }
        }
    }

    private fun refresh() {
        val current = stream
        val audio = pipeline.isAudioActive
        if (current != null && _state.value.phase == StreamPhase.STREAMING && audio != audioActive) {
            audioActive = audio
            current.sink.setAudioActive(audio)
        }
        if (current != null && _state.value.phase == StreamPhase.STREAMING) {
            recoveryTick(current)
            publishRecovery()
            renewalTick(current)
            publishRenewal()
            mediaTick()
        }
        current?.uplink?.refreshCounters()
        _state.update {
            it.copy(
                pipeline = pipeline.snapshot() ?: it.pipeline,
                uplink = current?.uplink?.status?.value ?: it.uplink,
                senderStats = current?.uplink?.stats?.value ?: it.senderStats,
                links = current?.uplink?.linkStats?.value ?: it.links,
                vpnBlocksBonding = links?.vpnBlocked?.value == true,
                linkNetworks = links?.linkNetworks,
                sink = current?.sink?.snapshot() ?: it.sink,
                nowUs = clockUs(),
            )
        }
    }

    companion object {
        private const val TAG = "SwirlStream"
        const val REFRESH_MS = 500L
        const val DETACH_WAIT_MS = 5_000L
        const val END_ATTEMPTS = 90
        const val END_RETRY_DELAY_MS = 10_000L

        /** One renew request at most this long (SWIRL-140); [SessionRenewal] counts it as failed then. */
        const val RENEW_TIMEOUT_MS = SessionRenewal.TIMEOUT_MS
    }
}
