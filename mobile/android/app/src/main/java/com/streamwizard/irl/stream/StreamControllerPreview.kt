package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.settings.VideoFormat
import kotlinx.coroutines.flow.update

// Pre-live camera and microphone of [StreamController] (SWIRL-318): a "warm" pipeline that runs
// with no sender sink while the live screen shows, so going live adds the sink to it (no camera
// reopen, no black frame) and Stop goes back to it. SWIRL-373: pre-live the video encoder idles
// (the GL stage draws only the preview); going live feeds it on the running session. SWIRL-383:
// the microphone's AAC encoder is off with it; capture and the level meter run on.

/** What a running pipeline was started with; a start that wants the same reuses it. */
internal data class PipelineRun(val allowSoftware: Boolean, val withAudio: Boolean, val format: VideoFormat, val audioKbps: Int, val mic: MicChoice)

/** What runs on the pipeline. Control thread only. */
internal class PipelineRuns(controlThread: OwnerThread) {
    var current: PipelineRun? by controlThread.field(null)
        private set

    /** A stream's sink is on the pipeline (start to teardown). */
    var live by controlThread.field(false)
        private set
    val running get() = current != null

    fun started(run: PipelineRun) {
        current = run
    }

    fun stopped() {
        current = null
    }

    fun wentLive() {
        live = true
    }

    fun leftLive() {
        live = false
    }
}

/**
 * A run worth going live on (pre-live no watchdog looks at it): no fault, and fresh frames or
 * still in its start grace, for video and (when it has it) audio. Else the start opens a new run.
 */
internal fun usableRun(s: MediaHealthSample, nowUs: Long, withAudio: Boolean): Boolean {
    fun fresh(runStart: Long?, last: Long?, stallUs: Long, graceUs: Long): Boolean {
        runStart ?: return false
        val l = last?.takeIf { it >= runStart }
        return if (l != null) nowUs - l <= stallUs else nowUs - runStart <= graceUs
    }
    val video = s.videoFault == null &&
        fresh(s.videoRunStartedUs, s.lastVideoFrameUs, MediaWatchdog.VIDEO_STALL_US, MediaWatchdog.START_GRACE_US)
    val audio = !withAudio || (s.audioError == null &&
        fresh(s.audioRunStartedUs, s.lastAudioFrameUs, MediaWatchdog.AUDIO_STALL_US, MediaWatchdog.AUDIO_START_GRACE_US))
    return video && audio
}

/**
 * The live screen shows (main thread): camera and (with [withAudio]) microphone run without a
 * stream, at the live start bitrate. No foreground service: only while the screen is in front.
 * A running stream is left alone; a pre-live run with another microphone choice restarts.
 */
fun StreamController.startPreview(withAudio: Boolean) {
    wantPreview(true)
    startRefresh()
    val run = PipelineRun(allowSoftware = false, withAudio = withAudio, format = _state.value.videoFormat, audioKbps = audioBitrate.loadKbps(), mic = micChoices.choice)
    val bps = BitrateLimits.startKbps(_state.value.maxBitrateKbps) * 1_000
    control.execute {
        // A run kept behind another screen (SWIRL-402) may have lost the camera or mic meanwhile: reuse only a delivering one.
        if (pipelineRuns.live || (pipelineRuns.current == run && usableRun(pipeline.health(), clockUs(), withAudio))) return@execute
        startPipeline(run, bps, encode = false)
        _state.update { it.copy(pipeline = pipeline.snapshot() ?: it.pipeline) }
    }
}

/** The live screen is gone (main thread): camera and microphone off, unless a stream uses them. */
fun StreamController.stopPreview() {
    wantPreview(false)
    if (stream == null) stopRefresh()
    control.execute {
        if (!pipelineRuns.running || pipelineRuns.live) return@execute
        pipeline.stop()
        pipelineRuns.stopped()
    }
}

/**
 * Control thread, for a stream's start: [sink] on the running pipeline when it was started the
 * same way and still delivers ([usableRun]; a keyframe asked for, as after a session switch),
 * else a new pipeline run.
 */
internal fun StreamController.startLivePipeline(sink: ProtocolSink, startKbps: Int, allowSoftware: Boolean, withAudio: Boolean) {
    pipeline.addSink(sink)
    // A maximum lowered while the sender started already caps the start.
    val encoderBps = minOf(startKbps, _state.value.maxBitrateKbps) * 1_000
    val run = PipelineRun(allowSoftware, withAudio, _state.value.videoFormat, audioBitrate.loadKbps(), micChoices.choice)
    val reuse = pipelineRuns.current == run && usableRun(pipeline.health(), clockUs(), withAudio)
    if (reuse) {
        log("going live on the running camera")
        pipeline.setBitrate(encoderBps)
        // SWIRL-373: the pre-live encoder idled; frames from now on, the keyframe below as before.
        pipeline.setVideoEncoding(true)
    } else {
        if (pipelineRuns.current == run) log("the running camera or microphone is not delivering, starting them again")
        startPipeline(run, encoderBps, encode = true)
    }
    pipelineRuns.wentLive()
    try {
        onPipelineStarted(_state.value.maxBitrateKbps * 1_000)
    } catch (e: RuntimeException) {
        log("pipeline start hook failed: ${e.javaClass.simpleName}")
    }
    // After the hook, so a phone recording starts with this keyframe.
    if (reuse) pipeline.requestKeyframe()
    sink.setAudioActive(pipeline.isAudioActive)
    sink.startTicker()
}

/**
 * Control thread. Order: no more frames, codecs and camera off (kept for the live screen's
 * preview, only the phone recording ends), rest of the merger, sender.
 */
internal fun StreamController.teardown(s: Stream) {
    pipeline.removeSink(s.sink)
    pipelineRuns.leftLive()
    onLiveEnded()
    if (!previewWanted) {
        pipeline.stop()
        pipelineRuns.stopped()
    } else {
        pipeline.setVideoEncoding(false) // SWIRL-373: back to the preview alone, nothing is sent
    }
    s.sink.stop()
    s.uplink.close()
    log(s.summary("stopped"))
}

/** Control thread: a new pipeline run (stops a running one first); [encode] false: the encoder idles (SWIRL-373, pre-live). */
private fun StreamController.startPipeline(run: PipelineRun, bitrateBps: Int, encode: Boolean) {
    // The pipeline keeps the switch; set again so a run never starts out of step.
    pipeline.setMicMuted(_state.value.micMuted)
    applyMicProcessing()
    pipeline.setVideoFormat(run.format)
    // With the start, not before it: a running run is stopped first, never restarted for it.
    pipeline.start(previewSurface?.takeIf { it.isValid }, bitrateBps, run.allowSoftware, run.withAudio, encodeVideo = encode)
    pipelineRuns.started(run)
}
