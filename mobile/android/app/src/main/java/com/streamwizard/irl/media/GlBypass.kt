package com.streamwizard.irl.media

import android.content.Context
import androidx.core.content.edit
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.streamRotationDegrees

/**
 * GL bypass (SWIRL-373): when nothing needs drawing, the camera writes straight into the encoder
 * surface and the GL stage does not run (it costs a GPU pass, and the encoder converts its RGBA
 * frames with new buffers every frame). Developer switch "Skip the GL stage", on by default and
 * saved, so it can be A/B measured on the phone. Read at each video start. SWIRL-403: a preview
 * never needs the stage: a bypassed run gives the camera a second, small output that a
 * preview-only stage draws ([PipelineVideo.previewOnlyStage]).
 */
object GlBypassSwitch {
    private const val FILE = "dev_gl_bypass"
    private const val KEY_ON = "on"

    fun isOn(context: Context): Boolean = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(KEY_ON, true)

    fun set(context: Context, on: Boolean) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit { putBoolean(KEY_ON, on) }
}

/** What the bypass decisions look at, gathered in one place ([glBypassInputs]). */
data class GlBypassInputs(
    val switchOn: Boolean,
    val pip: Boolean,
    /** The web overlay or a cover card (SWIRL-379) is drawn into the stream. */
    val overlay: Boolean,
    /** The stream's turn now (0 or 180, [streamRotationDegrees]). */
    val streamDegrees: Int,
)

/** The inputs from where the pipeline keeps them: the stream turns for [lockedRotation], else [displayRotation]. */
fun glBypassInputs(
    switchOn: Boolean,
    pipWanted: Boolean,
    overlayWanted: VideoSize?,
    lockedRotation: Int?,
    displayRotation: Int,
    plan: CameraPlan,
    coverOn: Boolean = false,
) = GlBypassInputs(
    switchOn = switchOn,
    pip = pipWanted,
    overlay = overlayWanted != null || coverOn,
    streamDegrees = streamRotationDegrees(lockedRotation ?: displayRotation, plan.sensorOrientation, plan.facing == Facing.FRONT),
)

/** The GL stage is needed now: PiP or the stream overlay is drawn, or the stream is turned ([streamDegrees] 180). */
fun glStageNeeded(pip: Boolean, overlay: Boolean, streamDegrees: Int): Boolean = pip || overlay || streamDegrees != 0

/**
 * At a video start: run without the GL stage, also with the orientation lock off. A turn that
 * needs the stage while live then costs one video restart with the stage ([glStageMissing]);
 * [stageKept] (a stream that already needed it) keeps the stage until that stream ends.
 */
fun glBypassAtStart(i: GlBypassInputs, stageKept: Boolean = false): Boolean =
    i.switchOn && !stageKept && !glStageNeeded(i.pip, i.overlay, i.streamDegrees)

/**
 * At Go Live: a bypassed run restarts with the stage before any frame goes out, unless a start
 * now would still bypass (phone turned, PiP or overlay on since its start).
 */
fun glStageNeededToGoLive(bypassed: Boolean, i: GlBypassInputs): Boolean = bypassed && !glBypassAtStart(i)

/**
 * A run in GL bypass that needs the stage now: PiP or the overlay wanted, or [fed] (live) and
 * turned. Unfed the turn does not matter: nothing is sent (the preview stage draws the turn). A staged run ([bypassed] false) never needs a restart for it, so a turn back
 * to 0 costs nothing.
 */
fun glStageMissing(bypassed: Boolean, fed: Boolean, i: GlBypassInputs): Boolean =
    bypassed && glStageNeeded(i.pip, i.overlay, if (fed) i.streamDegrees else 0)

/**
 * SWIRL-403: the size of a bypassed run's second camera output (the preview stage's input): the
 * largest of [sizes] (the camera's) with [stream]'s aspect that fits 1280x720, so the camera's
 * extra stream stays cheap; else the smallest of that aspect below the stream's size. Null: none
 * (no second output: never a second full-size stream).
 */
fun previewOutputSize(sizes: List<VideoSize>, stream: VideoSize): VideoSize? {
    val sameAspect = sizes.filter { it.width.toLong() * stream.height == it.height.toLong() * stream.width }
    return sameAspect.filter { maxOf(it.width, it.height) <= 1280 && minOf(it.width, it.height) <= 720 }.maxByOrNull { it.area }
        ?: sameAspect.filter { it.area < stream.area }.minByOrNull { it.area }
}

/** What Go Live does with the running video half ([GlBypassState.goLive]). */
enum class GoLiveVideo { KEEP, RESTART_WITH_STAGE, RESTART_BYPASSED }

/**
 * The bypass state of one pipeline run; changed under the pipeline's lock, read from any thread.
 * [stageKept]: this stream already paid one restart for the stage, so every later start in it
 * keeps the stage (one such restart per stream at most, no back-and-forth).
 */
class GlBypassState {
    @Volatile var bypassed = false
        private set

    @Volatile var stageKept = false
        private set

    /**
     * A video start: true = bypass, the camera writes straight into the encoder (SWIRL-403: also
     * before live and with a preview, which the preview stage draws: Go Live and a preview that
     * comes or goes then need no restart).
     */
    fun start(i: GlBypassInputs): Boolean {
        bypassed = glBypassAtStart(i, stageKept)
        return bypassed
    }

    /** The video half stopped, or its start failed. */
    fun stopped() {
        bypassed = false
    }

    /** The stream ended (encoder idle) or a new pipeline run: the next stream may bypass again. */
    fun streamEnded() {
        stageKept = false
    }

    /**
     * Go Live, before any frame goes out. A bypassed run that now needs the stage restarts with
     * it and keeps it; a [staged] run (left from an earlier stream, or started turned) that would
     * bypass now restarts bypassed. No loop: the two need opposite [bypassed], and the restart's
     * start sees the same inputs under the lock, so it lands in the state asked for (then KEEP).
     */
    fun goLive(staged: Boolean, i: GlBypassInputs): GoLiveVideo = when {
        glStageNeededToGoLive(bypassed, i) -> GoLiveVideo.RESTART_WITH_STAGE.also { stageKept = true }
        staged && !stageKept && glBypassAtStart(i) -> GoLiveVideo.RESTART_BYPASSED
        // A staged run goes live as it is: it keeps the stage until the stream ends (one restart for it per stream at most).
        else -> GoLiveVideo.KEEP.also { if (staged) stageKept = true }
    }

    /** A bypassed run needs the stage now ([glStageMissing]): true = restart; while [fed] the stage then stays. */
    fun restartForStage(fed: Boolean, i: GlBypassInputs): Boolean {
        if (!glStageMissing(bypassed, fed, i)) return false
        if (fed) stageKept = true
        return true
    }

    /**
     * A camera switch that makes a new encoder (no stage to keep it, SWIRL-293): while [fed] on a
     * bypassed run the restart takes the stage, so later switches in this stream keep the encoder.
     */
    fun encoderSwitch(fed: Boolean) {
        if (bypassed && fed) stageKept = true
    }
}
