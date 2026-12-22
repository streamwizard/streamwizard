package com.streamwizard.irl.media

import android.content.Context
import android.os.Build
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.audio.MicDenoise
import com.streamwizard.irl.media.audio.MicGain
import com.streamwizard.irl.media.audio.MicMute
import com.streamwizard.irl.media.audio.MicrophoneAacEncoder
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.settings.SharedPreferencesAudioBitrate
import com.streamwizard.irl.media.camera.Camera2VideoSource
import com.streamwizard.irl.media.camera.CameraCapabilities
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CameraSelection
import com.streamwizard.irl.media.camera.CameraSettingsStore
import com.streamwizard.irl.media.camera.CameraSwitcher
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.PipAvailability
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.SharedPreferencesPipSettings
import com.streamwizard.irl.media.camera.SharedPreferencesCameraSettings
import com.streamwizard.irl.media.camera.SwitchAction
import com.streamwizard.irl.media.camera.SwitchKeyframeTrigger
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.camera.VideoTimestampGuard
import com.streamwizard.irl.media.camera.keepsEncoder
import com.streamwizard.irl.media.camera.planCapture
import com.streamwizard.irl.media.camera.planSwitch
import com.streamwizard.irl.media.camera.recreatesEncoder
import com.streamwizard.irl.media.encoder.EncoderCatalog
import com.streamwizard.irl.media.encoder.EncoderSettings
import com.streamwizard.irl.media.encoder.MediaCodecCatalog
import com.streamwizard.irl.media.encoder.VideoBitrateTarget
import com.streamwizard.irl.media.recording.LocalRecorder
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.usableVideoFormat
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * Camera → hardware encoder and microphone → AAC encoder → sinks. While running, every encoded
 * frame of both streams goes through one [AvFanOut] (which repeats the audio config with every
 * video keyframe) to the stats and the attached sinks: the local recorder and the sinks added
 * with [addSink] (the protocol sink, `net.ProtocolSink`, which puts them in capture order with a
 * [CaptureOrderMerger]). Audio is optional: without the microphone permission, or if the
 * microphone fails, video runs alone.
 *
 * The preview is optional and can come and go while the encoders run ([attachPreview],
 * [detachPreview]; SWIRL-98: streaming with the screen off or the app in the background). The
 * encoder and its input surface keep running across both: the GL stage draws the preview
 * (SWIRL-403; in bypass a preview-only stage on a second camera output). The camera writes a
 * preview only without an encoder, rebuilding its session for each change.
 *
 * Camera choice (SWIRL-107): [cameraControl] picks the lens, flips front/back and keeps the saved
 * camera settings. A switch while running keeps audio, the sinks, the sender and the session.
 * Another lens of the same logical camera is a new zoom ratio on the running camera and encoder.
 * Another camera id at the encoder's size keeps the encoder (SWIRL-293): the GL stage gets a new
 * input for the new camera, whose first exposure asks for a keyframe. Without the GL stage, or
 * for a camera without the encoder's size, it restarts the video half: the camera and a new
 * encoder (new MediaCodec and input surface) at the encoder's size, or at the nearest size the
 * camera offers, and at the current bitrate; the new encoder opens with CONFIG + keyframe. A
 * hardware encoder is never fed a second camera's buffers (the stage feeds it its own): on the
 * S24 Ultra the front and back cameras deliver different vendor buffer formats and
 * `c2.qti.hevc.encoder` kept the first one's, encoding green noise for the
 * other camera. Video capture timestamps stay increasing across all of them
 * ([VideoTimestampGuard]). What the streamer chose is kept in a [CameraSelection]: every start
 * and every video restart opens that camera at that zoom.
 *
 * Failures (SWIRL-123): camera and encoder errors are recorded as a [VideoFault], and a
 * [MediaActivity] sink notes when each encoder last delivered a frame; [health] hands both to the
 * stream's watchdog, which calls [restartVideo] or [restartAudio]. A restart replaces only the
 * failed half; the fan-out, its sinks, the mute switch, the stats and the timestamp guard stay.
 * A camera switch is not a failure: [MediaHealthSample.videoSwitchStartedUs] gives its pause in
 * the frames the watchdog's start grace, and the errors of a camera closed for a switch are not
 * reported ([Camera2VideoSource]).
 *
 * Threads: control calls ([start], [stop], [restartVideo], [restartAudio], [attachPreview],
 * [detachPreview], recording, [addSink], [removeSink]) come from one thread (the caller's control
 * thread); camera switches run on the pipeline's own camera-switch thread. Every change of the
 * camera, the encoders or the run ([prepare], [start], [stop], both restarts, previews,
 * recording and camera switches) holds one [lock], so a switch and a watchdog restart run one
 * after the other, never together. Nothing done under the lock waits for a thread that can wait
 * for the lock (the camera, codec and audio threads never take it). [setBitrate],
 * [requestKeyframe], zoom, [isAudioActive], [health] and [snapshot] take no lock and are safe
 * from any thread.
 */
class CameraEncodePipeline(
    private val context: Context,
    private val catalog: EncoderCatalog = MediaCodecCatalog(),
    settings: CameraSettingsStore = SharedPreferencesCameraSettings(context),
    private val overlayMix: OverlayStreamMix? = null, // overlay sound (SWIRL-363), from the overlay pages into every mic encoder
) : StreamingPipeline {
    data class EncoderInfo(
        val name: String,
        val hardware: Boolean,
        val settings: EncoderSettings,
    )

    private val fanOut = AvFanOut()

    /** One mute switch for every microphone encoder of this pipeline (SWIRL-114). */
    private val micMute = MicMute()

    // Gain and noise reduction for every microphone encoder of this pipeline (SWIRL-116).
    private val micGain = MicGain()
    private val micDenoise = MicDenoise(log = { Log.i(TAG, it) })

    /** Sinks that get every frame of every run (re-attached by [start]). */
    private val extraSinks = CopyOnWriteArrayList<EncodedFrameSink>()

    @Volatile internal var audio: MicrophoneAacEncoder? = null
        private set

    @Volatile internal var audioOffReason: String? = null
        private set

    internal val recording = PipelineRecording(
        context,
        fanOut,
        encoderInfo = { video.encoderInfo },
        audioActive = { audio?.isActive == true },
        requestKeyframe = { video.encoder?.requestKeyframe() },
        setError = { error = it },
    )

    @Volatile internal var error: String? = null
        private set

    /**
     * Serializes every change of the camera, the encoders and the run: [prepare], [start], [stop],
     * [restartVideo], [restartAudio], previews, recording and camera switches.
     */
    internal val lock = Any()

    /** Read once in [prepare]. */
    @Volatile internal var inventory: CameraInventory? = null

    /** The camera and zoom the streamer chose; what every start and video restart opens. */
    internal val selection = CameraSelection()

    // Run settings, written under the lock.
    @Volatile internal var running = false

    @Volatile private var allowSoftware = false

    @Volatile private var withAudio = false
    private var audioBitrateBps = AudioBitrate.DEFAULT_KBPS * 1_000

    /** The preview the screen shows (null: none); a video restart routes it again. */
    @Volatile internal var previewSurface: Surface? = null

    /**
     * The newest video bitrate asked for ([start], [setBitrate]; the streamer's maximum is
     * already applied by the sender's `EncoderBitrate`): what a video restart, by the watchdog or
     * by a switch, starts the new encoder at.
     */
    private val bitrateTarget = VideoBitrateTarget()

    // Health and restarts (SWIRL-123). Written under the lock (faults also on camera and codec
    // threads), read by health() from any thread.
    internal val activity = MediaActivity()

    @Volatile internal var videoFault: VideoFault? = null

    @Volatile internal var videoRunStartedUs: Long? = null

    /** The latest camera switch of the current video run (its frames pause for a moment). */
    @Volatile internal var videoSwitchStartedUs: Long? = null

    @Volatile private var audioRunStartedUs: Long? = null

    internal val switchThread = Executors.newSingleThreadExecutor { Thread(it, "swirl-camera-switch").apply { isDaemon = true } }

    /** Picture-in-picture (SWIRL-347): the screens' switch, layout and heat (off at CRITICAL); [pipRun] its small camera. */
    val pip = PipControl(SharedPreferencesPipSettings(context), switchThread, { PipAvailability.read(context) }, log = { Log.i(TAG, it) })
    private val pipRun = PipelinePip(
        context, pip, { inventory }, { video.format.frameRate.fps }, { cameraControl.state.value.mirrorFrontPreview },
        { stage, stageFailed -> onPipPreviewLost(stage, stageFailed) },
    ) { cam, message -> onPipLost(cam, message) }

    internal val keyframeTrigger = SwitchKeyframeTrigger(
        requestKeyframe = { video.encoder?.requestKeyframe() },
        clockUs = CaptureClock::nowUs,
        onSwitched = { durationUs, encoded -> cameraControl.onSwitched(durationUs, encoded) },
    )

    internal val video: PipelineVideo = PipelineVideo(
        context,
        catalog,
        fanOut,
        selection,
        bitrateTarget,
        keyframeTrigger,
        mirrorFrontPreview = { cameraControl.state.value.mirrorFrontPreview },
        onPreviewUpsideDown = { cameraControl.onPreviewUpsideDown(it) },
        imageState = { cameraControl.state.value },
        setError = { error = it },
        onFault = { videoFault = it; if (pipRun.onVideoFault()) recoverWithoutPip(it.message) },
        pip = pipRun,
    )

    private val devicePort = newDevicePort()

    /** Lens choice, flip, mirror and the saved start camera (SWIRL-107), for the screens. */
    val cameraControl = CameraSwitcher(devicePort, settings, switchThread, Build.VERSION.SDK_INT, log = { Log.i(TAG, it) })

    init {
        pip.port = newPipPort()
    }

    /** The streamer's video format (SWIRL-117); [planFormat] turns it into the run's [PipelineVideo.format]. */
    @Volatile private var wantedFormat = VideoFormat()

    override fun setVideoFormat(format: VideoFormat) {
        wantedFormat = format
        pip.setFormat(format.frameRate.fps, format.resolution.size)
    }

    /**
     * Under the lock: the plan for [caps] at the wanted format, a choice this phone cannot do at
     * its default ([usableVideoFormat]); sets the run's format for the encoder and later switches.
     */
    private fun planFormat(caps: CameraCapabilities): CameraPlan? {
        val wanted = wantedFormat
        val f = usableVideoFormat(wanted, runCatching { catalog.encoders() }.getOrDefault(emptyList()), caps, allowSoftware)
        if (f != wanted) Log.w(TAG, "video format $wanted not supported here, using $f")
        video.format = f
        return planCapture(caps, f.frameRate.fps, f.resolution.size)
    }

    /**
     * Reads the cameras and plans the start camera (the saved one, else the back main camera);
     * the preview surface must use [CameraPlan.size].
     */
    override fun prepare(): CameraPlan? = synchronized(lock) {
        selection.plan?.let { return it }
        val inv = runCatching { CameraInventory.read(context) }
            .onFailure { Log.w(TAG, "camera list unreadable (${it.javaClass.simpleName})") }
            .getOrNull()
        if (inv == null || inv.lenses.isEmpty()) {
            error = "No camera found"
            return null
        }
        inventory = inv
        val lens = pipMainLens(inv) ?: cameraControl.startLens(inv.lenses) ?: inv.lenses.first()
        val p = inv.capabilities(lens.cameraId)?.let(::planFormat)
        if (p == null) {
            error = "The camera offers no output size for video"
            return null
        }
        selection.select(p, lens.zoomRatio)
        cameraControl.load(inv.lenses, lens, p.size)
        return p
    }

    /**
     * Switch thread (SWIRL-107): moves to [lens] at [zoom] against what runs now ([planSwitch]).
     * Another camera id while an encoder runs ([recreatesEncoder]) keeps the encoder when the GL
     * stage feeds it ([keepsEncoder], SWIRL-293: only the camera changes), else restarts the
     * video half for it; either blocks until the old camera is stopped and the new one started.
     * Every kind of reopen marks a pause in the frames for the watchdog
     * ([MediaHealthSample.videoSwitchStartedUs]), so it is not a failure and starts no restart.
     */
    internal fun switchCamera(lens: LensOption, zoom: Float): SwitchAction = synchronized(lock) {
        val requestedAtUs = CaptureClock.nowUs()
        val inv = inventory ?: return SwitchAction.Unavailable("camera list not read yet")
        val caps = inv.capabilities(lens.cameraId) ?: return SwitchAction.Unavailable("camera ${lens.cameraId} has no video outputs")
        val source = video.camera
        val encoderSize = video.encoderInfo?.settings?.let { VideoSize(it.width, it.height) }
        val f = video.format
        val fromClock = selection.plan?.timestampSource
        val action = planSwitch(source != null, source?.cameraId, encoderSize, lens, caps, f.frameRate.fps, f.resolution.size, zoom)
        selection.apply(action, zoom)
        when {
            action is SwitchAction.Zoom -> source?.setZoomRatio(action.ratio)
            action.keepsEncoder(video.glStage != null, Build.VERSION.SDK_INT, fromClock, f.frameRate.fps, video.encoderInfo?.settings?.frameRate) ->
                switchKeepingEncoder(zoom, requestedAtUs)
            action.recreatesEncoder -> {
                video.glBypass.encoderSwitch(video.encoding) // SWIRL-373: once with the stage, then seamless again
                val plan = selection.plan
                val sizeNote = if (action is SwitchAction.Rebuild) "camera has no ${action.fromSize}, now at ${plan?.size}" else "same size ${plan?.size}"
                Log.i(
                    TAG,
                    "camera switch ${source?.cameraId} -> ${plan?.cameraId}: video encoder recreated for the new camera " +
                        "(new MediaCodec and input surface, $sizeNote, ${bitrateTarget.latestBps} bps; " +
                        "a hardware encoder must not get a second camera's buffers)",
                )
                restartVideoLocked(switchRequestedAtUs = requestedAtUs)
            }
            // No encoder (preview only): the new camera on the same preview surface.
            action is SwitchAction.Reopen -> {
                if (running) videoSwitchStartedUs = requestedAtUs
                if (video.previewOnlyStage != null) restartVideoLocked() else source?.switchTo(action.plan, zoom) // SWIRL-475 switch 3: new stage
            }
            else -> Unit
        }
        action
    }

    /** Under the lock (SWIRL-293): the selected camera into the running encoder; a restart if the GL stage cannot take it. */
    internal fun switchKeepingEncoder(zoom: Float, requestedAtUs: Long) {
        val plan = selection.plan ?: return
        Log.i(TAG, "camera switch ${video.camera?.cameraId} -> ${plan.cameraId}: same video encoder through the GL stage (${plan.size}, ${bitrateTarget.latestBps} bps)")
        if (running) videoSwitchStartedUs = requestedAtUs
        if (!video.switchCamera(plan, zoom, previewSurface, requestedAtUs)) restartVideoLocked(switchRequestedAtUs = requestedAtUs)
    }

    /**
     * Starts the camera into the encoder (if a hardware encoder fits) and into [preview] when
     * given. Without an encoder the preview still runs and [Snapshot.error] says why; without
     * both the camera stays off.
     */
    override fun start(preview: Surface?, bitrateBps: Int, allowSoftware: Boolean, withAudio: Boolean, encodeVideo: Boolean): Unit = synchronized(lock) {
        stop()
        video.encoding = encodeVideo // SWIRL-373: before the camera and stage start, no side effects
        video.glBypass.streamEnded() // a new run: a stage kept by an earlier stream ends here
        error = null
        this.allowSoftware = allowSoftware // before prepare: planFormat checks software encoders with it
        val prepared = prepare() ?: return
        // The format may have changed since prepare (SWIRL-117): plan the start camera again.
        inventory?.capabilities(prepared.cameraId)?.let(::planFormat)?.takeIf { it != prepared }?.let { p ->
            selection.select(p, selection.zoom)
            if (p.size != prepared.size) cameraControl.setPreviewSize(p.size)
        }
        this.withAudio = withAudio
        // SWIRL-312: read once per run; a watchdog mic restart mid-stream keeps this rate.
        audioBitrateBps = SharedPreferencesAudioBitrate(context).loadKbps() * 1_000
        previewSurface = preview
        bitrateTarget.startRun(bitrateBps)
        video.stats = null
        video.guard = VideoTimestampGuard(fanOut) { video.encoder?.requestKeyframe() }
        keyframeTrigger.disarm()
        fanOut.add(activity)
        // Ends a switch at the new encoder's first picture (after the timestamp guard).
        fanOut.add(keyframeTrigger)
        extraSinks.forEach(fanOut::add)
        startVideo(bitrateBps, firstOfRun = true)
        if (withAudio) {
            startAudio()
        } else {
            audioOffReason = "no microphone permission, recording video only"
        }
        running = true
    }

    /**
     * Under the lock: the selected camera into a new encoder (when one fits) and into
     * [previewSurface]. Keeps [PipelineVideo.stats] when set (a restart: the screen's counters and the longest
     * gap go on), the timestamp guard and the fan-out's other sinks. [forSwitch]: the run of a
     * camera switch, a pause in the frames on purpose for the watchdog.
     */
    private fun startVideo(bitrateBps: Int, firstOfRun: Boolean, forSwitch: Boolean = false) {
        val plan = selection.plan ?: return
        val zoom = selection.zoom
        val preview = previewSurface
        videoFault = null
        val runStartUs = CaptureClock.nowUs()
        videoSwitchStartedUs = if (forSwitch && running) runStartUs else null
        videoRunStartedUs = runStartUs
        video.start(plan, zoom, preview, bitrateBps, allowSoftware, firstOfRun)
    }

    private fun startAudio() {
        audioOffReason = null
        audioRunStartedUs = CaptureClock.nowUs()
        val dumpDir = if (BuildConfig.DEBUG) context.filesDir else null
        audio = MicrophoneAacEncoder(context, fanOut, audioBitrateBps, dumpDir, micMute, gain = micGain, denoise = micDenoise, overlayMix = overlayMix, encode = video.encoding).also { it.start() }
    }

    private fun stopVideo() {
        video.stop()
    }

    /**
     * Under the lock: camera and video encoder again, for the selected camera at its zoom and the
     * newest bitrate (a watchdog restart, or a switch to another camera id). Audio, the mute, the
     * fan-out's sinks, the stats and the timestamp guard keep running. A recording stops: its MP4
     * cannot continue across a new encoder (new parameter sets, maybe a new size).
     *
     * A switch ([switchRequestedAtUs], when it was asked for) is timed to the new encoder's first
     * picture, and both the old run (while it stops) and the new one are marked as a switch for
     * the watchdog: for the start grace no failure and no restart, the same as any reopen.
     */
    internal fun restartVideoLocked(switchRequestedAtUs: Long? = null) {
        val bps = bitrateTarget.latestBps
        Log.i(TAG, "restarting camera ${selection.plan?.cameraId} (zoom ${selection.zoom}) and video encoder at $bps bps")
        val forSwitch = switchRequestedAtUs != null
        if (forSwitch && running) videoSwitchStartedUs = switchRequestedAtUs
        val streamRun = recording.continuingStreamRecording()
        stopRecording()
        stopVideo()
        error = null
        // After the old encoder stopped, so none of its frames ends the switch.
        if (switchRequestedAtUs != null) keyframeTrigger.armForNewEncoder(switchRequestedAtUs) else keyframeTrigger.disarm()
        startVideo(bps, firstOfRun = false, forSwitch = forSwitch)
        if (streamRun != null && running) recording.continueStreamRecording(streamRun)
    }

    /** Ends the camera-switch thread of a pipeline that is no longer used (after [stop]). */
    fun close() {
        switchThread.shutdown()
    }

    /** Stops recording, camera and encoder (in that order). Blocks until released. */
    override fun stop(): Unit = synchronized(lock) {
        running = false
        cameraControl.setTorch(false)
        stopRecording()
        audio?.stop()
        audio = null
        stopVideo()
        video.overlay.stopped() // SWIRL-358: the overlay page runs only with the pipeline
        pipRun.disarm()
        fanOut.clear()
        videoRunStartedUs = null
        videoSwitchStartedUs = null
        audioRunStartedUs = null
        videoFault = null
    }

    override fun restartVideo(preview: Surface?): Unit = synchronized(lock) {
        if (!running) return
        previewSurface = preview
        if (pipRun.ownsRestarts()) return // its checks reopen the camera: no second encoder restart for one fault
        pipRun.onVideoFault() // a stall restart too: never back with PiP, or it loops
        restartVideoLocked()
    }

    override fun restartAudio(): Unit = synchronized(lock) {
        if (!running || !withAudio) return
        Log.i(TAG, "restarting the microphone")
        audio?.stop()
        audio = null
        startAudio()
    }

    /**
     * The selected camera's id ([CameraSelection]; always an id of `getCameraIdList`: lenses of
     * a logical multi-camera are zoom ratios on it), or a logical camera that has it as a
     * physical sub-camera.
     */
    override fun isVideoCamera(cameraId: String): Boolean {
        val wanted = selection.plan?.cameraId ?: return false
        return cameraId == wanted || inventory?.availabilityIds(wanted)?.contains(cameraId) == true
    }

    override fun health(): MediaHealthSample {
        val mic = audio
        return MediaHealthSample(
            videoRunStartedUs = videoRunStartedUs,
            lastVideoFrameUs = lastVideoUs(),
            videoFault = videoFault,
            videoSwitchStartedUs = videoSwitchStartedUs,
            audioWanted = running && withAudio,
            audioRunStartedUs = audioRunStartedUs,
            lastAudioFrameUs = lastAudioUs(),
            audioError = mic?.failure,
            micSilenced = mic?.isSilenced == true,
            inCall = running && withAudio && inCall(context),
        )
    }

    override fun setVideoEncoding(on: Boolean) = applyVideoEncoding(on)

    /** Shows the camera in [surface] (at the capture size) while running; returns at once. */
    override fun attachPreview(surface: Surface): Unit = synchronized(lock) {
        previewSurface = surface
        // SWIRL-403: a stage draws it (the preview stage in bypass); never a restart for a preview.
        video.attachPreview(surface)
    }

    /** Removes the preview; blocks until the camera no longer writes to it. Encoders keep running. */
    override fun detachPreview(): Unit = synchronized(lock) {
        previewSurface = null
        video.detachPreview()
    }

    /**
     * Attaches [sink] to this and every later run until [removeSink]. While running it gets
     * frames from the next one on, on the encoder threads (serialized by the fan-out).
     */
    override fun addSink(sink: EncodedFrameSink) {
        if (extraSinks.addIfAbsent(sink) && running) fanOut.add(sink)
    }

    override fun removeSink(sink: EncodedFrameSink) {
        extraSinks.remove(sink)
        fanOut.remove(sink)
    }

    /** Whether the microphone encoder runs or is starting (false: video only, or audio failed). */
    override val isAudioActive: Boolean get() = audio?.isActive == true

    override fun setBitrate(bps: Int) {
        // Written before the encoder is read; a restart writes the encoder before reading this.
        if (!bitrateTarget.set(bps)) return
        video.encoder?.setBitrate(bps)
    }

    /** Between two encoders of a video restart (every camera switch): the bitrate the new one gets. */
    override val videoBitrateBps: Int?
        get() = video.encoder?.requestedBitrateBps ?: bitrateTarget.latestBps.takeIf { running && it > 0 }

    override fun setMicMuted(muted: Boolean) {
        micMute.set(muted)
    }

    val isMicMuted: Boolean get() = micMute.isMuted

    override fun setMicGainDb(db: Float) = micGain.set(db)

    override fun setNoiseReduction(on: Boolean) = micDenoise.set(on)

    override fun setOverlayInPreview(on: Boolean) { video.overlayInPreview = on }

    override fun micLevel(): AudioLevel? = audio?.takeIf { it.isActive }?.fastLevel()

    override fun requestKeyframe() {
        video.encoder?.requestKeyframe()
    }

    /** Starts writing to a new folder under the app-private `files/recordings/` (camera test screen). */
    fun startRecording(): File? = synchronized(lock) { recording.startRecording() }

    /**
     * Records the running stream into [dir] (SWIRL-199, debug "Record on the phone"), for the
     * whole run: [stop] ends it. A video restart (camera switch to another camera id, watchdog)
     * cannot go on in the same MP4, so the recording continues in `[dir]/part-2`, `part-3`, …
     * unless it had ended on its own (disk). Never asks for a keyframe: it is called right after
     * [start], before the encoder's first CONFIG, and a restart's new encoder starts with one.
     * [onEnded] hears a recording that ends early; it must not block. False without an encoder.
     * [layout]: the streamer's recording writes MP4 parts instead (SWIRL-122).
     */
    fun startStreamRecording(dir: File, onEnded: (StreamRecordingPolicy.EndReason) -> Unit, layout: StreamRecordingLayout = StreamRecordingLayout.Debug): Boolean = synchronized(lock) {
        if (!running) return false
        recording.startStreamRecording(dir, onEnded, layout)
    }

    /** Ends the stream recording into [dir] with [layout] (if it is the current one) without waiting for the disk. */
    fun stopStreamRecording(dir: File, layout: StreamRecordingLayout = StreamRecordingLayout.Debug): Unit = synchronized(lock) { recording.stopStreamRecording(dir, layout) }

    /**
     * Stops the current recording. A stream recording closes its files on its own thread and
     * logs its summary there (returns null); the camera test's waits (up to 5 s) for its summary.
     */
    fun stopRecording(): LocalRecorder.Summary? = synchronized(lock) { recording.stopRecording() }

    override fun snapshot(): PipelineSnapshot {
        val enc = video.encoder
        val rec = recording.recorder
        val st = video.stats?.snapshot()
        val aud = audio?.snapshot()
        val cam = video.camera
        return PipelineSnapshot(
            running = video.camera != null,
            error = error,
            camera = selection.plan,
            encoder = video.encoderInfo,
            targetBitrateBps = enc?.targetBitrateBps,
            stats = st,
            captureToOutputUs = enc?.lastCaptureToOutputUs,
            sensorLeadUs = cam?.sensorLeadUs,
            timestampsMatched = video.timestampCheck?.matched ?: 0,
            timestampsChecked = video.timestampCheck?.checked ?: 0,
            ptsClock = video.mapper?.domain?.let { "$it, offset ${(video.mapper?.offsetUs ?: 0) / 1_000} ms" },
            malformedBuffers = enc?.malformedBuffers ?: 0,
            nonIncreasingTimestamps = enc?.nonIncreasingTimestamps ?: 0,
            keyframesWithoutConfig = enc?.keyframesWithoutConfig ?: 0,
            recordingDir = rec?.dir,
            recordingFrames = rec?.framesWritten ?: 0,
            recordingAudioFrames = rec?.audioFramesWritten ?: 0,
            recordingAvStartOffsetUs = rec?.avStartOffsetUs,
            recordingError = rec?.error,
            encoders = video.encoderList,
            audio = aud,
            audioOffReason = audioOffReason,
            avHeadOffsetUs = fanOut.headOffsetUs,
            audioConfigsRepeated = fanOut.audioConfigsRepeated,
            previewMode = cam?.let { video.previewMode },
            previewReconfigurations = cam?.reconfigurations ?: 0,
            cameraSwitches = keyframeTrigger.switches,
            lastCameraSwitchMs = keyframeTrigger.lastSwitchUs?.let { it / 1_000 },
            videoTimestampDrops = video.guard?.dropped ?: 0,
            cameraProcessing = cam?.appliedProcessing,
        )
    }

    private companion object {
        const val TAG = "SwirlPipeline"
    }
}
