package com.streamwizard.irl.media

import android.content.Context
import android.os.Build
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.camera.Camera2VideoSource
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CameraPower
import com.streamwizard.irl.media.camera.CameraPowerSwitches
import com.streamwizard.irl.media.camera.CameraSelection
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.CaptureStyle
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.SwitchKeyframeTrigger
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.camera.VideoTimestampGuard
import com.streamwizard.irl.media.camera.encoderFps
import com.streamwizard.irl.media.camera.mainPhysicalId
import com.streamwizard.irl.media.camera.preLiveFpsRange
import com.streamwizard.irl.media.camera.setEncoderIdle
import com.streamwizard.irl.media.camera.setFocusExposure
import com.streamwizard.irl.media.encoder.EncoderCatalog
import com.streamwizard.irl.media.encoder.EncoderChoice
import com.streamwizard.irl.media.encoder.EncoderDescriptor
import com.streamwizard.irl.media.encoder.EncoderRequest
import com.streamwizard.irl.media.encoder.MediaCodecVideoEncoder
import com.streamwizard.irl.media.encoder.VideoBitrateTarget
import com.streamwizard.irl.media.encoder.selectEncoder
import com.streamwizard.irl.media.gl.CoverCardStyle
import com.streamwizard.irl.media.gl.GlRotateStage
import com.streamwizard.irl.media.gl.GlStageTimeout
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.power.PipePowerSwitches
import com.streamwizard.irl.power.withPipePower
import com.streamwizard.irl.settings.VideoFormat

/**
 * The video half of a [CameraEncodePipeline]: camera -> [GlRotateStage] -> hardware encoder ->
 * the fan-out, and the stats and timestamp checks on it. SWIRL-373: with nothing to draw the
 * camera writes straight into the encoder ([bypassed]); the black check of the first frames
 * ([GlRotateStage]) is skipped then, and a small second camera output feeds [previewOnlyStage]. [start], [switchCamera] and [stop] come
 * under the pipeline's lock; the fields are read from any thread.
 */
internal class PipelineVideo(
    private val context: Context,
    private val catalog: EncoderCatalog,
    private val fanOut: AvFanOut,
    private val selection: CameraSelection,
    private val bitrateTarget: VideoBitrateTarget,
    private val keyframeTrigger: SwitchKeyframeTrigger,
    private val mirrorFrontPreview: () -> Boolean,
    private val onPreviewUpsideDown: (Boolean) -> Unit,
    private val imageState: () -> CameraUiState,
    private val setError: (String?) -> Unit,
    private val onFault: (VideoFault) -> Unit,
    /** Picture-in-picture's small camera (SWIRL-347): opened before each main camera, closed first. */
    val pip: PipelinePip,
) {
    /** The web overlay drawn into the stream (SWIRL-358): its input on each new stage. */
    val overlay = PipelineOverlay(setError)

    @Volatile var camera: Camera2VideoSource? = null

    /** The run's video format (SWIRL-117, set at plan time): every encoder of the run, restarts and switches too. */
    @Volatile var format = VideoFormat()

    @Volatile var encoder: MediaCodecVideoEncoder? = null

    /** Camera -> [GlRotateStage] -> encoder (SWIRL-113): turns the stream 180 when needed. */
    @Volatile var glStage: GlRotateStage? = null

    /**
     * SWIRL-403: a bypassed run's preview-only stage (no encoder output). The camera's second,
     * small output ([previewOutputSize]) feeds it for the whole run, shown or not, so a preview
     * that comes or goes never touches the camera session or the encoder.
     */
    @Volatile var previewOnlyStage: GlRotateStage? = null

    /** Size of [previewOnlyStage]'s camera output. */
    private var previewStageSize: VideoSize? = null

    /** SWIRL-475: the camera power test switches of this run (debug builds), read at each [start]. */
    @Volatile var power = CameraPower()

    /** The stage that draws the preview ([glStage], or [previewOnlyStage] in bypass); null: the camera draws it, or none. */
    val previewDrawer: GlRotateStage? get() = glStage ?: previewOnlyStage

    /** A running stage draws the preview: not failed, and (preview-only) its camera output not dropped. */
    val stageDrawsPreview: Boolean get() = previewDrawer?.let {
        stageDraws(it.failed, previewOnly = it === previewOnlyStage, cameraDroppedOutput = camera?.secondOutputDropped == true)
    } ?: false

    /** For the snapshot ([previewModeLabel]). */
    val previewMode: String get() = previewModeLabel(stageDrawsPreview, encoder != null)

    /** The camera screen's display rotation; kept while no screen shows (background stream). */
    @Volatile var displayRotation = Surface.ROTATION_90

    /** Orientation lock (SWIRL-113): the pinned display rotation; while set, [displayRotation] does not turn the stream. */
    @Volatile var lockedRotation: Int? = null

    /**
     * SWIRL-373: false while nothing is sent (before live): the stage draws only the preview, or a
     * bypassed run's camera writes only its second output, so the encoder gets no frames. Kept across restarts.
     */
    @Volatile var encoding = true

    /** The stream's cover and the gate that drops video while a cover is on and no stage draws it (SWIRL-379). */
    val coverGate = CoverFrameGate(requestKeyframe = { encoder?.requestKeyframe() }, log = { Log.i(TAG, it) })

    /** What viewers see instead of the camera (SWIRL-379); set through [coverGate]. Each stage reads it per frame. */
    val cover: StreamCover get() = coverGate.cover

    /** The seconds before a workflow's photo, over the stream's picture; 0: none, [VIEWER_FLASH]: the photo's flash ([showViewerCountdown]). Each stage reads it per frame. */
    @Volatile var countdown = 0

    /** The cover cards' look (SWIRL-379), set by the app (AppContainer) before any stage. */
    @Volatile var coverCard = CoverCardStyle()

    /** SWIRL-65: the stream overlays in the preview (each stage reads it per frame); off while the layout canvas is open. */
    @Volatile var overlayInPreview = true

    /** SWIRL-373: whether this run's camera writes straight into the encoder, no GL stage ([bypassed]). */
    val glBypass = GlBypassState()

    val bypassed: Boolean get() = glBypass.bypassed

    /** The GL stage failed to start once: said once, later runs fall back quietly. */
    private var glStartWarned = false

    @Volatile var encoderInfo: CameraEncodePipeline.EncoderInfo? = null

    @Volatile var stats: FrameStats? = null

    @Volatile var timestampCheck: SensorTimestampCheck? = null

    @Volatile var mapper: CaptureTimestampMapper? = null

    @Volatile var encoderList: List<String> = emptyList()

    /** Per run (made by [CameraEncodePipeline.start]), kept across video restarts: capture timestamps keep increasing. */
    @Volatile var guard: VideoTimestampGuard? = null

    /**
     * Under the lock: [plan] at [zoom] into a new encoder (when one fits) and into [preview].
     * Keeps [stats] when set (a restart: the screen's counters and the longest gap go on), the
     * timestamp guard and the fan-out's other sinks.
     */
    fun start(plan: CameraPlan, zoom: Float, preview: Surface?, bitrateBps: Int, allowSoftware: Boolean, firstOfRun: Boolean) {
        power = CameraPowerSwitches.read(context)
        var encoderSurface: Surface? = null
        val source = newSource(plan, zoom)
        if (power.noEncoderBeforeLive && !encoding) return startWithoutEncoder(source, plan, preview, zoom)

        val all = runCatching { catalog.encoders() }.getOrDefault(emptyList())
        encoderList = all.map(::describe)
        if (firstOfRun) all.forEach { Log.i(TAG, "encoder: ${describe(it)}") }
        val f = format
        // A lens without the run's fps runs at its nearest range (chooseFpsRange): tell the encoder that rate.
        val fps = plan.encoderFps(f.frameRate.fps)
        val request = EncoderRequest(plan.size.width, plan.size.height, fps, bitrateBps, allowSoftware = allowSoftware, codec = f.codec)
        when (val choice = selectEncoder(all, request, Build.VERSION.SDK_INT)) {
            is EncoderChoice.NoEncoder -> {
                setError(choice.reason)
                onFault(VideoFault(VideoFault.Kind.NO_ENCODER, choice.reason, CaptureClock.nowUs()))
                Log.w(TAG, choice.reason)
            }
            is EncoderChoice.Selected -> {
                val realtimeBase = Build.VERSION.SDK_INT >= 33
                val sensorOnBoottime = plan.timestampSource == SensorTimestampSource.REALTIME
                val mapper = CaptureTimestampMapper.detecting(
                    timestampBaseRealtime = realtimeBase,
                    sensorBoottimeUs = if (sensorOnBoottime) source.sensorTimestamps else null,
                    log = { Log.i(TAG, it) },
                )
                this.mapper = mapper
                val frameStats = stats ?: FrameStats().also { stats = it }
                fanOut.remove(frameStats)
                fanOut.add(frameStats)
                checkTimestamps(source, plan, mapper)
                val out = guard ?: VideoTimestampGuard(fanOut) { encoder?.requestKeyframe() }.also { guard = it }
                val enc = MediaCodecVideoEncoder(choice.encoder.name, choice.settings.withPipePower(PipePowerSwitches.read(context)), mapper, coverGate.guard(out)) { message ->
                    reportError(message)
                    onFault(VideoFault(VideoFault.Kind.ENCODER, message, CaptureClock.nowUs()))
                }
                try {
                    val input = enc.start()
                    val rotationWarned = glStartWarned
                    if (glBypass.start(bypassInputs(plan, atStart = true))) Log.i(TAG, "GL bypass: the camera writes straight into the encoder")
                    val stage = if (bypassed) null else startGlStage(input, plan)
                    // SWIRL-379: never the camera straight into the encoder while a cover is on: no video (a fault) instead.
                    if (stage == null && !bypassed && cover != StreamCover.None) throw CoverWithoutStage()
                    // Bypassed, or the stage failed to start: the camera feeds the encoder, a preview-only stage the preview.
                    if (stage == null) previewOnlyStage = startPreviewOnlyStage(plan)
                    // The stage draws every preview (SWIRL-403): a front camera mirrored per the setting.
                    stage?.mirrorFrontPreview = mirrorFrontPreview
                    stage?.encoderPaused = !encoding
                    stage?.coverCard = coverCard
                    stage?.coverSource = { cover }
                    stage?.countdownSource = { countdown }
                    stage?.overlayInPreview = { overlayInPreview }
                    glStage = stage
                    // A stage draws the cover from its first frame; a run bypassed while a cover came on stays cut until its restart.
                    coverGate.started(stageDraws = stage != null, CaptureClock.nowUs())
                    applyStreamRotation()
                    encoderSurface = stage?.inputSurface ?: input
                    encoder = enc
                    // A setBitrate that came while no encoder ran (it only saw the old or no
                    // encoder) must not be lost: the sender's EncoderBitrate counts it as applied.
                    bitrateTarget.missedSince(bitrateBps)?.let(enc::setBitrate)
                    encoderInfo = CameraEncodePipeline.EncoderInfo(choice.encoder.name, choice.encoder.isHardware, enc.applied ?: choice.settings)
                    // "Stream rotation unavailable" just set: the overlay's message must not replace it.
                    overlay.attach(stage, quiet = glStartWarned != rotationWarned)
                    Log.i(TAG, "selected ${choice.encoder.name}, sensor clock ${plan.timestampSource}, TIMESTAMP_BASE_REALTIME ${if (realtimeBase) "requested" else "n/a"}")
                } catch (e: Exception) {
                    // The camera must never start into a stage whose encoder is gone.
                    overlay.detach()
                    glStage?.release()
                    glStage = null
                    releasePreviewOnlyStage()
                    glBypass.stopped()
                    encoderSurface = null
                    enc.stop()
                    val cause = if (e is CoverWithoutStage) e.message!! else "encoder did not start"
                    setError(if (e is CoverWithoutStage) cause else "Encoder ${choice.encoder.name} failed to start: ${e.message}")
                    onFault(VideoFault(VideoFault.Kind.ENCODER, cause, CaptureClock.nowUs()))
                    Log.e(TAG, "encoder start failed", e)
                }
            }
        }

        if (encoderSurface != null) source.onOpened = pip.beforeMainStart(glStage, plan)
        source.style = styleFor(source.onOpened != null, plan)
        pip.routePreview(previewDrawer, preview)
        if (encoderSurface != null || preview != null) {
            // The camera's second output: the preview stage's input (bypass), or without an encoder the preview itself.
            val second = if (encoderSurface != null) previewOnlyStage?.inputSurface?.takeUnless { dropsHiddenPreview() && preview == null } else preview
            source.power.secondSize = previewStageSize
            startSource(source, encoderSurface, second, zoom)
        } else {
            source.stop()
        }
    }

    /**
     * Under the lock (SWIRL-293): a switch to [plan]'s camera keeps the running encoder. The old
     * camera stops, the GL stage gets a new input for the new one ([GlRotateStage.newInput]), and
     * the new camera's first exposure asks for a keyframe ([SwitchKeyframeTrigger.arm], timed
     * from [requestedAtUs]). No new parameter sets and no rate control restart; the encoder only
     * sees the stage's buffers, never a camera's, so two cameras' buffer formats never meet
     * there (SWIRL-107). False without a stage or encoder, or when the stage cannot take a new
     * input (the old camera is stopped by then): the caller restarts the video half.
     */
    fun switchCamera(plan: CameraPlan, zoom: Float, preview: Surface?, requestedAtUs: Long): Boolean {
        val stage = glStage ?: return false
        val pts = mapper
        if (encoder == null || pts == null) return false
        pip.stop(stage)
        camera?.stop()
        camera = null
        val input = try {
            stage.newInput(plan.size, plan.sensorOrientation, plan.facing == Facing.FRONT)
        } catch (e: Exception) {
            Log.w(TAG, "GL stage cannot take the new camera (${e.message})")
            return false
        }
        // Armed only now: the old camera's callbacks all came before its stop returned.
        keyframeTrigger.arm(requestedAtUs)
        val source = newSource(plan, zoom)
        source.onOpened = pip.beforeMainStart(stage, plan)
        source.style = styleFor(source.onOpened != null, plan)
        pip.routePreview(stage, preview)
        checkTimestamps(source, plan, pts)
        startSource(source, input, null, zoom)
        return true
    }

    /**
     * SWIRL-475 test switch 3: before live no encoder at all; the camera's only output is the
     * preview stage's small input (no stage: the preview itself). Go Live restarts the video half.
     */
    private fun startWithoutEncoder(source: Camera2VideoSource, plan: CameraPlan, preview: Surface?, zoom: Float) {
        previewOnlyStage = startPreviewOnlyStage(plan)
        val input = previewOnlyStage?.inputSurface
        Log.i(TAG, "camera power test: no encoder before live, camera output ${if (input != null) "preview stage $previewStageSize" else "preview"} only")
        source.style = styleFor(false, plan)
        source.power.stageInput = input != null
        source.power.secondSize = previewStageSize
        pip.routePreview(previewDrawer, preview)
        if (input != null) onPreviewUpsideDown(false) // the stage draws the preview, as with an encoder
        if (input != null || preview != null) startSource(source, null, input ?: preview, zoom) else source.stop()
    }

    /** SWIRL-475: the capture style with the test switches; PiP keeps its own ([CaptureStyle.of]). */
    internal fun styleFor(withPip: Boolean, plan: CameraPlan) = CaptureStyle.of(
        withPip,
        power,
        physicalId = if (power.physicalMain) pip.inventory()?.let { mainPhysicalId(it, plan.cameraId) } else null,
    )

    /** SWIRL-475 test switch 7: while fed, a bypassed run's preview stage loses its camera output while no preview shows. */
    private fun dropsHiddenPreview() = power.dropHiddenPreview && encoding && encoder != null

    /** Switch 7: the preview stage's camera output back, unless the camera dropped it after a failed session (SWIRL-403). */
    private fun restoreStageOutput() {
        val c = camera ?: return
        if (!c.secondOutputDropped) previewOnlyStage?.let { c.attachPreview(it.inputSurface) }
    }

    private fun newSource(plan: CameraPlan, zoom: Float) = Camera2VideoSource(
        context,
        // SWIRL-475 test switch 2: a lower AE rate before live (the encoder keeps the run's rate).
        preLiveFpsRange(power, pip.inventory()?.capabilities(plan.cameraId)?.fpsRanges, encoding)?.let { plan.copy(fpsRange = it) } ?: plan,
        onError = { message ->
            reportError(message)
            onFault(VideoFault(VideoFault.Kind.CAMERA, message, CaptureClock.nowUs()))
        },
        zoomRatio = zoom,
        mirrorFrontPreview = mirrorFrontPreview,
        onPreviewUpsideDown = onPreviewUpsideDown,
        imageState = imageState,
        switchKeyframe = keyframeTrigger,
    ).also {
        it.encoderIdle = !encoding
        it.power.switches = power
    }

    /** Under the lock (SWIRL-373): the encoder gets frames ([on]) or idles; the stage first, so a fed frame is drawn. */
    fun feedEncoder(on: Boolean) {
        encoding = on
        if (!on) glBypass.streamEnded()
        glStage?.encoderPaused = !on
        camera?.setEncoderIdle(!on)
        // Switch 7: idle, the camera must not write only into the encoder: the preview stage's output comes back.
        if (!on && power.dropHiddenPreview) restoreStageOutput()
    }

    /** The fan-out's sensor timestamp check, for [source]'s timestamps. */
    private fun checkTimestamps(source: Camera2VideoSource, plan: CameraPlan, mapper: CaptureTimestampMapper) {
        val sensorOnBoottime = plan.timestampSource == SensorTimestampSource.REALTIME
        val check = SensorTimestampCheck(source.sensorTimestamps) { if (sensorOnBoottime) 0L else mapper.offsetUs }
        timestampCheck?.let(fanOut::remove)
        timestampCheck = check
        fanOut.add(check)
    }

    private fun startSource(source: Camera2VideoSource, encoderSurface: Surface?, preview: Surface?, zoom: Float) {
        camera = source
        source.start(encoderSurface, preview)
        // A zoom (no lock) that came while the source was being made.
        val latestZoom = selection.zoom
        if (latestZoom != zoom) source.setZoomRatio(latestZoom)
        // A restart of the same camera keeps the tapped focus/exposure (SWIRL-109): taken now, its AF
        // scan and a long-press lock run once the new session is configured (focusOnNewSession).
        selection.focus.takeIf { !it.isDefault }?.let { source.setFocusExposure(it, newTap = true) }
    }

    /**
     * Under the lock (SWIRL-403): a GL stage draws the preview ([previewDrawer]); the camera writes
     * it only without an encoder (then no stage can run). A stage-less run with an encoder that is
     * not bypassed (the stage failed to start) shows none. With an encoder the camera's outputs never change
     * (except SWIRL-475 test switch 7: while fed, the preview stage's output goes while no preview shows).
     */
    fun attachPreview(surface: Surface) {
        pip.routePreview(previewDrawer, surface)
        val stage = previewOnlyStage
        if (encoder == null && stage == null) camera?.attachPreview(surface)
        else if (power.dropHiddenPreview && encoder != null && stage != null) restoreStageOutput() // switch 7
    }

    fun detachPreview() {
        pip.routePreview(previewDrawer, null)
        if (encoder == null && previewOnlyStage == null) camera?.detachPreview()
        else if (dropsHiddenPreview() && previewOnlyStage != null) camera?.dropPreview() // switch 7, never the last output; no wait
    }

    /** Under the lock, while running (SWIRL-358): the stream overlay's input onto the running stage or off it, per [PipelineOverlay.wanted]. */
    fun applyOverlay() {
        if (overlay.wanted != null) overlay.attach(glStage) else overlay.detach()
    }

    /** A run in GL bypass that needs the stage now ([GlBypassState.restartForStage]): restart. */
    fun restartForStage(fed: Boolean): Boolean = glBypass.restartForStage(fed, bypassInputs(selection.plan ?: return false))

    /** At Go Live ([GlBypassState.goLive]): keep the video half, or restart it with or without the stage. */
    fun goLive(): GoLiveVideo = glBypass.goLive(glStage != null, bypassInputs(selection.plan ?: return GoLiveVideo.KEEP, atStart = true))

    /** [atStart]: the video (re)starts or goes live now, so the stage costs no interruption: also for a countdown that may come ([ViewerCountdown]). */
    private fun bypassInputs(plan: CameraPlan, atStart: Boolean = false) = glBypassInputs(
        switchOn = GlBypassSwitch.isOn(context),
        pipWanted = pip.wanted,
        overlayWanted = overlay.wanted,
        coverOn = cover != StreamCover.None || (atStart && ViewerCountdown.expected(context)),
        lockedRotation = lockedRotation,
        displayRotation = displayRotation,
        plan = plan,
    )

    fun stop() {
        glBypass.stopped()
        pip.stop(glStage)
        camera?.stop()
        camera = null
        overlay.detach()
        glStage?.release()
        glStage = null
        releasePreviewOnlyStage()
        encoder?.stop()
        encoder = null
        encoderInfo = null
    }

    fun applyStreamRotation() {
        glStage?.displayRotation = lockedRotation ?: displayRotation
        previewOnlyStage?.displayRotation = lockedRotation ?: displayRotation
    }

    /**
     * SWIRL-403: the preview-only stage of a stage-less run, at [previewOutputSize], or null (no
     * preview this run, the stream goes on). Its GL faults only log: the stream never depends on it.
     */
    private fun startPreviewOnlyStage(plan: CameraPlan): GlRotateStage? {
        val sizes = pip.inventory()?.capabilities(plan.cameraId)?.outputSizes.orEmpty()
        val size = previewOutputSize(sizes, plan.size)
        previewStageSize = size
        if (size == null) {
            Log.w(TAG, "no small camera output with the stream's aspect: no preview this run")
            return null
        }
        return try {
            GlRotateStage(null, size, plan.sensorOrientation, plan.facing == Facing.FRONT, onRotationChange = {}) { Log.w(TAG, "preview stage: $it") }.also {
                it.mirrorFrontPreview = mirrorFrontPreview
                it.displayRotation = lockedRotation ?: displayRotation
                Log.i(TAG, "preview-only stage on a second camera output at $size (front ${plan.facing == Facing.FRONT})")
            }
        } catch (e: Exception) {
            Log.w(TAG, "preview stage did not start; no preview this run", e)
            null
        }
    }

    /** After the camera stopped: the preview stage goes. */
    private fun releasePreviewOnlyStage() {
        previewOnlyStage?.release()
        previewOnlyStage = null
    }

    /** The GL stage into [input], or null (no stream rotation, the camera feeds [input] directly). */
    private fun startGlStage(input: Surface, plan: CameraPlan): GlRotateStage? = try {
        GlRotateStage(
            input,
            plan.size,
            plan.sensorOrientation,
            plan.facing == Facing.FRONT,
            onRotationChange = { encoder?.requestKeyframe() },
        ) { message ->
            reportError(message)
            onFault(VideoFault(VideoFault.Kind.ENCODER, message, CaptureClock.nowUs()))
        }
    } catch (e: GlStageTimeout) {
        throw e
    } catch (e: Exception) {
        Log.e(TAG, "GL stage did not start; streaming without rotation", e)
        if (!glStartWarned) {
            glStartWarned = true
            setError("Stream rotation unavailable (${e.message}); the stream keeps one direction")
        }
        null
    }

    private fun reportError(message: String) {
        Log.w(TAG, message)
        setError(message)
    }

    private fun describe(e: EncoderDescriptor) =
        "${e.name} ${e.codec.label} ${if (e.isHardware) "hw" else "sw"}${if (e.isAlias) " alias" else ""}"
}


/** SWIRL-403: a stage draws the preview unless it failed or, preview-only, the camera dropped its input. */
internal fun stageDraws(failed: Boolean, previewOnly: Boolean, cameraDroppedOutput: Boolean): Boolean =
    !failed && !(previewOnly && cameraDroppedOutput)

/** The snapshot's preview mode: "stage" (a stage draws it), "camera" (no encoder: the camera writes it) or "none". */
internal fun previewModeLabel(stageDraws: Boolean, hasEncoder: Boolean): String = when {
    stageDraws -> "stage"
    !hasEncoder -> "camera"
    else -> "none"
}

/** SWIRL-379: a start with a cover on and no GL stage: no video rather than the camera in the stream. */
private class CoverWithoutStage : IllegalStateException("Cover on but the video stage did not start: video paused so the camera is not streamed")

private const val TAG = "SwirlPipeline"
