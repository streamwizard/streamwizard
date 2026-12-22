package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.VideoFault

/**
 * A simulated pipeline on a fake clock for [MediaWatchdog] tests. Each half delivers a frame every
 * 100 ms until it breaks; a broken half stays silent until a restart, which fixes it only while
 * the device is available again (another app may hold the camera). The watchdog is polled every
 * 500 ms like the controller's refresh tick; a restarted run sends its first frame 300 ms later.
 */
internal class WatchdogSim(audio: Boolean = true) {
    val w = MediaWatchdog()
    var now = 1_000_000_000L
    var s = MediaHealthSample(
        videoRunStartedUs = now,
        audioWanted = audio,
        audioRunStartedUs = if (audio) now else null,
    )
    var cameraAvailable = true
    var videoBroken = false
    var micBroken = false
    private var videoFrom = now + 300_000
    private var audioFrom = now + 300_000
    val restarts = ArrayList<Pair<MediaPart, Long>>()

    /** Times of the video restarts that were early, for a "camera available" event (SWIRL-168). */
    val earlyRestarts = ArrayList<Long>()
    private var ticks = 0L

    /**
     * When set, a video restart while the camera is taken fails with this camera error 500 ms
     * after it opened the camera (as on the S24), instead of just sending no picture.
     */
    var openFault: String? = null
    private var openFaultAt: Long? = null

    /** How long a video restart runs before it is done (0: done within the poll that asked). */
    var restartTakesMs = 0L
    private var videoRestartDoneAt: Long? = null

    /** Fake time in 100 ms steps; the watchdog runs on every fifth. */
    fun advance(ms: Long) = repeat((ms / 100).toInt()) {
        now += 100_000
        videoRestartDoneAt?.let { if (now >= it) finishVideoRestart() }
        openFaultAt?.let {
            if (now >= it) {
                openFaultAt = null
                s = s.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, openFault!!, now))
            }
        }
        if (!videoBroken && now >= videoFrom) s = s.copy(lastVideoFrameUs = now)
        if (!micBroken && now >= audioFrom && s.audioError == null) s = s.copy(lastAudioFrameUs = now)
        if (++ticks % 5 == 0L) poll()
    }

    fun poll() {
        for (part in w.poll(now, s)) {
            restarts += part to now
            when (part) {
                MediaPart.VIDEO -> {
                    check(videoRestartDoneAt == null) { "a video restart while one is in flight" }
                    if (w.videoRestartForCameraAvailable) earlyRestarts += now
                    if (restartTakesMs == 0L) finishVideoRestart() else videoRestartDoneAt = now + restartTakesMs * 1_000
                }
                MediaPart.AUDIO -> {
                    s = s.copy(audioRunStartedUs = now, audioError = null)
                    micBroken = false
                    audioFrom = now + 300_000
                    w.onRestartDone(part, now)
                }
            }
        }
    }

    /** The new video run starts: it works only while the camera is free. */
    private fun finishVideoRestart() {
        videoRestartDoneAt = null
        s = s.copy(videoRunStartedUs = now, videoFault = null)
        videoBroken = !cameraAvailable
        videoFrom = now + 300_000
        openFaultAt = if (videoBroken && openFault != null) now + 500_000 else null
        w.onRestartDone(MediaPart.VIDEO, now)
    }

    val videoRestartInFlight: Boolean get() = videoRestartDoneAt != null

    /** Another app takes the camera now: it disconnects, and restarts fail with "Camera error 2". */
    fun takeCamera() {
        cameraAvailable = false
        videoBroken = true
        openFault = "Camera error 2"
        s = s.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected (in use by another app?)", now))
    }

    /** The OS reports the camera available; like the controller, polls at once when a restart is due now. */
    fun cameraAvailableEvent(): CameraAvailableOutcome {
        val outcome = w.onCameraAvailable(now, s)
        if (outcome == CameraAvailableOutcome.RESTART_NOW) poll()
        return outcome
    }

    /** Video restart times relative to [t0], ms. */
    fun videoRestartsMsAfter(t0: Long) = restarts.filter { it.first == MediaPart.VIDEO }.map { (it.second - t0) / 1_000 }

    fun health() = w.health()

    /** Advances until [cond] holds; returns the time it took, ms (fails after [limitMs]). */
    fun until(limitMs: Long = 30_000, cond: (MediaHealth) -> Boolean): Long {
        val start = now
        while (!cond(health())) {
            advance(100)
            check(now - start <= limitMs * 1_000) { "not within $limitMs ms: ${health()}" }
        }
        return (now - start) / 1_000
    }
}
