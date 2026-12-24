package com.streamwizard.irl.stream

import com.streamwizard.irl.media.camera.CameraAvailability
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// Media failures of [StreamController] (SWIRL-123, SWIRL-168, SWIRL-169): watchdog tick, camera availability, restarts, video lane.

/** The video lane of the current stream's sink (SWIRL-169); every new sink gets it. */
internal class VideoLane(mainThread: OwnerThread) {
    var active by mainThread.field(true)
        private set

    /** False when it was that already. */
    fun set(active: Boolean): Boolean {
        if (this.active == active) return false
        this.active = active
        return true
    }

    fun reset() {
        active = true
    }
}

/** Watches [cameras] becoming free (SWIRL-168) and numbers each watch, so a report of an older one (stopped) can be dropped. */
internal class CameraWatch(private val cameras: CameraAvailability, mainThread: OwnerThread) {
    private var current by mainThread.field(0)

    fun start(onAvailable: (cameraId: String, watch: Int) -> Unit) {
        val watch = ++current
        cameras.start { onAvailable(it, watch) }
    }

    /** Safe when nothing is watched. */
    fun stop() {
        current++
        cameras.stop()
    }

    fun isCurrent(watch: Int) = watch == current
}

/**
 * Media watchdog tick (main thread, every [StreamController.REFRESH_MS] while streaming, SWIRL-123): reads the
 * pipeline's health, publishes it and runs the restarts it asks for on the control thread.
 */
internal fun StreamController.mediaTick() {
    val now = clockUs()
    val before = _state.value.media
    for (part in watchdog.poll(now, pipeline.health())) {
        if (part == MediaPart.VIDEO && watchdog.videoRestartForCameraAvailable) log("camera available again, restarting video now")
        restart(part)
    }
    val health = watchdog.health()
    logMediaChange(before, health)
    // Inactive from the failure ("video failed") and from a failed restart run; active again
    // when video is back. A restart made it active already, before it ran (restart()).
    setVideoLane(!watchdog.videoDown)
    _state.update {
        it.copy(
            media = health,
            videoRestarts = watchdog.restarts(MediaPart.VIDEO),
            audioRestarts = watchdog.restarts(MediaPart.AUDIO),
        )
    }
}

/**
 * Watches cameras becoming free while this stream streams (SWIRL-168). Main thread; the
 * reports are handled on [scope], and dropped once the watch stopped (one Android had
 * already queued) or for another stream.
 */
internal fun StreamController.startCameraWatch() {
    cameraWatch.start { id, watch ->
        // The report's own time (SWIRL-340): a late main thread must not move our own camera
        // close after the new run's fault, where it would count as another app letting go.
        val atUs = clockUs()
        scope.launch { onCameraAvailable(id, watch, atUs) }
    }
}

/**
 * Main thread: camera [cameraId] became available at [atUs]. Only the camera video wants now counts;
 * the watchdog decides (nothing while video is healthy, so Android's reports of every free
 * camera right after the start do nothing). A restart due now runs from a media tick at once.
 */
internal fun StreamController.onCameraAvailable(cameraId: String, watch: Int, atUs: Long) {
    if (!cameraWatch.isCurrent(watch) || stream == null || _state.value.phase != StreamPhase.STREAMING) return
    if (!pipeline.isVideoCamera(cameraId)) return
    when (watchdog.onCameraAvailable(atUs, pipeline.health())) {
        CameraAvailableOutcome.RESTART_NOW -> mediaTick()
        CameraAvailableOutcome.AFTER_CURRENT_RESTART ->
            log("camera available again during a video restart, the next one comes at once if it fails")
        CameraAvailableOutcome.IGNORED -> Unit
    }
}

/** Restarts [part] on the control thread; the watchdog hears when it is done. */
internal fun StreamController.restart(part: MediaPart) {
    log("restarting ${part.name.lowercase()} (attempt ${watchdog.restarts(part)})")
    if (part == MediaPart.VIDEO) {
        // SWIRL-169: audio waits for video again from now (main thread), before restartVideo
        // can run on the control thread, so the new run's first frames are put in capture
        // order against audio as usual. Nothing this lane change does can put them out of
        // order: audio the sink released while the lane was inactive went out before now,
        // and an audio frame is captured before it is encoded and released, so its capture
        // timestamp is older than now; the new run's frames are exposed by a camera that
        // restartVideo opens after now, so theirs are newer (both on the capture clock,
        // BOOTTIME µs: video pts mapped by CaptureTimestampMapper per encoder, audio from
        // AudioTimestamper; the camera open, 100+ ms, is far more than their errors of a few
        // ms). A video frame captured before now can still arrive: output the failed run's
        // encoder still drains while restartVideo stops it. And video that comes back with
        // no restart while the lane is inactive (a stalled camera that resumes by itself, a
        // camera switch made during the failure) is behind audio already released until the
        // next tick sees it back. The merger sends such frames at once and counts them in
        // lateFrames.
        setVideoLane(true)
    }
    scope.launch {
        withContext(controlDispatcher) {
            // Stopped meanwhile: the teardown queued after this stops everything anyway.
            if (!pipelineRuns.running || _state.value.phase != StreamPhase.STREAMING) return@withContext
            when (part) {
                MediaPart.VIDEO -> {
                    pipeline.restartVideo(previewSurface?.takeIf { it.isValid })
                    // The new encoder opens with a keyframe; ask anyway, for an encoder that
                    // only came back from an error.
                    pipeline.requestKeyframe()
                }
                MediaPart.AUDIO -> pipeline.restartAudio()
            }
        }
        watchdog.onRestartDone(part, clockUs())
    }
}

/**
 * Main thread: the current sink's video lane (SWIRL-169). The sink takes its own short lock
 * (as for [ProtocolSink.setAudioActive]); going inactive releases the audio it holds at once.
 * One log line per change.
 */
internal fun StreamController.setVideoLane(active: Boolean) {
    if (!videoLane.set(active)) return
    stream?.sink?.setVideoActive(active)
    log(if (active) "capture order: audio waits for video again" else "capture order: audio no longer waits for video")
}

internal fun StreamController.logMediaChange(before: MediaHealth, after: MediaHealth) {
    fun line(name: String, b: PartHealth, a: PartHealth) {
        if (b == a) return
        when {
            a is PartHealth.Failed && (b !is PartHealth.Failed || b.reason != a.reason) -> log("$name failed: ${a.reason}")
            a is PartHealth.Taken && b !is PartHealth.Taken -> log("$name: ${a.reason}")
            a == PartHealth.Ok && (b is PartHealth.Failed || b is PartHealth.Taken) -> log("$name back")
        }
    }
    line("video", before.video, after.video)
    line("audio", before.audio, after.audio)
}
