package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.VideoFault

/** The two halves of the pipeline the watchdog restarts on their own. */
enum class MediaPart { VIDEO, AUDIO }

/** How one half of the pipeline is doing (SWIRL-123), for the status line. */
sealed interface PartHealth {
    /** Fresh frames are going out. */
    data object Ok : PartHealth

    /** Not used in this stream (audio without the microphone permission). */
    data object Off : PartHealth

    /** The microphone is held by a call or another app: nothing to restart, it comes back by itself. */
    data class Taken(val reason: String) : PartHealth

    /**
     * No fresh media. [failedAttempts] restarts did not bring it back; [restarting] while one is
     * on its way (or just done and waiting for frames); [restartable] false when a restart cannot
     * help (no encoder on this phone).
     */
    data class Failed(
        val reason: String,
        val sinceUs: Long,
        val failedAttempts: Int,
        val restarting: Boolean,
        val restartable: Boolean = true,
    ) : PartHealth
}

/** Video and audio health; [Ok] while nothing is wrong. */
data class MediaHealth(val video: PartHealth = PartHealth.Ok, val audio: PartHealth = PartHealth.Ok) {
    companion object {
        val OK = MediaHealth()
    }
}

/** What a "camera available again" event does to the video half ([MediaWatchdog.onCameraAvailable]). */
enum class CameraAvailableOutcome {
    /** Nothing: video is healthy, failed for another reason, or an early restart already ran. */
    IGNORED,

    /** The video restart is due now (the next poll returns it). */
    RESTART_NOW,

    /** A restart is in flight or its run is still in its grace: if that run fails, the next restart comes at once. */
    AFTER_CURRENT_RESTART,
}

/**
 * Watches the pipeline while streaming (SWIRL-123) and decides when to restart its video or audio
 * half. The controller feeds it a [MediaHealthSample] on every tick ([poll], every 500 ms), runs
 * the restarts it returns and reports each one done ([onRestartDone]). Pure and single-threaded;
 * times are µs of the capture clock.
 *
 * **Video fails** when no encoded frame came out for [VIDEO_STALL_US] (1 s; [START_GRACE_US], 3 s,
 * after a start or restart before the first frame), or at once once a camera or encoder error was
 * reported and no frame followed it for [FAULT_CONFIRM_US] (an error that does not stop the frames
 * is ignored). "No usable encoder" is shown and never restarted. A deliberate camera change
 * ([MediaHealthSample.videoSwitchStartedUs], SWIRL-107) pauses the frames: for [START_GRACE_US]
 * after its request a missing frame is no failure and no restart is started; a switch that hangs
 * fails by the normal rules after that. A reported fault still counts during the grace.
 *
 * **Audio** (when the stream has audio): a call in progress or a microphone silenced by the system
 * is [PartHealth.Taken]: shown, not restarted (Android gives the microphone back, and the encoder
 * sends silence meanwhile on Android 10+). Otherwise audio fails when the microphone encoder ended
 * with an error, or no audio frame came out for [AUDIO_STALL_US] (1 s; [AUDIO_START_GRACE_US],
 * 5 s, after a start, which includes the encoder delay measurement).
 *
 * **Restarts** of a failed half, one at a time: the first [backoffUs] (0.5 s) after the failure,
 * each next one after the previous restart had its start grace (or failed with an error) plus a
 * backoff that doubles from 0.5 s up to [BACKOFF_MAX_US] (10 s). It keeps trying while the stream
 * runs; from the first restart that did not help on, the status says so ("restart failed"). A half
 * counts as back once it delivers a frame within its stall window; the backoff resets after
 * [HEALTHY_RESET_US] (10 s) of health, so a part that keeps flapping waits longer and longer.
 *
 * **Camera available again** (SWIRL-168, [onCameraAvailable]): the OS says the camera video uses
 * became free (another app let go of it). While video is failed with a camera problem (a camera
 * error, or no frames; not an encoder error) the next video restart is due at once instead of
 * after its backoff: right away when no restart is in flight and the current run has failed;
 * else the event waits, and the restart comes as soon as the run of the restart in flight (or
 * the one just done, still in its start grace) fails. An event while video is healthy, after an
 * encoder error or without a restartable video half does nothing, except one that came after
 * the current run lost the camera (SWIRL-340): the poll that sees that run failed restarts at
 * once. Several events before that restart buy it once. An early restart counts like any other: the backoff exponent goes up by
 * one, so if it fails the next one waits the following backoff step.
 *
 * No restart loop: once an early restart has started, availability events are ignored until a
 * restart on the normal backoff has started (or video was healthy for [HEALTHY_RESET_US]), with
 * one exception (SWIRL-340): the early restart's run lost the camera (a camera fault) and the
 * event came after that loss, so another app took the camera and let go of it again (the Samsung
 * camera app reopens it briefly while it closes). That buys one more early restart. So at most
 * [MAX_EARLY_IN_ROW] early restarts lie between two backoff restarts, whatever the events: a
 * camera that reports "available" but keeps failing (or a restart whose own camera close makes
 * the OS report it available, which comes before the new run's fault) still backs off.
 */
class MediaWatchdog {
    private val video = Part()
    private val audio = Part()

    /** A new stream: forget everything. */
    fun reset() {
        video.reset()
        audio.reset()
        cameraFreeAtUs = null
    }

    /** One tick: updates the health and returns the halves to restart now. */
    fun poll(nowUs: Long, s: MediaHealthSample): List<MediaPart> {
        val restart = ArrayList<MediaPart>(2)
        if (pollVideo(nowUs, s)) restart += MediaPart.VIDEO
        if (pollAudio(nowUs, s)) restart += MediaPart.AUDIO
        return restart
    }

    /** A restart the last [poll] asked for has run (the pipeline's new run has started). */
    fun onRestartDone(part: MediaPart, nowUs: Long) {
        partOf(part).restartDone(nowUs)
    }

    /**
     * The camera video uses became available at [atUs] (SWIRL-168; the controller filters the
     * camera id), with the pipeline's health [s] at that moment. Says what that does; with
     * [CameraAvailableOutcome.RESTART_NOW] the next [poll] returns the video restart (the
     * controller polls at once).
     */
    fun onCameraAvailable(atUs: Long, s: MediaHealthSample): CameraAvailableOutcome {
        cameraFreeAtUs = atUs
        return video.cameraAvailable(atUs, earlyOk = videoCameraProblem, freedAfterLoss = freedAfterLoss(s))
    }

    /** The newest "camera available" event (SWIRL-340). */
    private var cameraFreeAtUs: Long? = null

    /**
     * SWIRL-340: the current video run lost the camera (a camera fault) and the camera became free
     * after that, so another app took it and let go of it again. The restart's own close of the
     * camera comes before its new run can fail, so it never counts.
     */
    private fun freedAfterLoss(s: MediaHealthSample): Boolean {
        val runStart = s.videoRunStartedUs ?: return false
        val fault = s.videoFault?.takeIf { it.kind == VideoFault.Kind.CAMERA && it.atUs >= runStart } ?: return false
        return (cameraFreeAtUs ?: return false) >= fault.atUs
    }

    /** The video restart the last [poll] returned was an early one for [onCameraAvailable]. */
    val videoRestartForCameraAvailable: Boolean get() = video.lastEarly

    /**
     * Video is failed and no restarted run is on its way (SWIRL-169): from the failure until the
     * next restart starts, and again from the moment that restart's run fails (the status says
     * "restart failed"). Nothing is expected from the video half then. False while video is
     * healthy (also during a camera switch's pause), from a restart's start until its run shows
     * a problem, and once video is back. As of the last [poll] / [onRestartDone].
     */
    val videoDown: Boolean get() = video.down

    /** The health as of the last [poll] / [onRestartDone]. */
    fun health(): MediaHealth = MediaHealth(video.health(), audioHealth())

    /** Restarts asked for since [reset], per half (for the screen's stats). */
    fun restarts(part: MediaPart): Int = partOf(part).restartsTotal

    /** The current video run's trouble is one a free camera can fix (no encoder error). */
    private var videoCameraProblem = true

    private var audioOff = true
    private var audioTaken: String? = null

    private fun audioHealth(): PartHealth = when {
        audioOff -> PartHealth.Off
        audioTaken != null -> PartHealth.Taken(audioTaken!!)
        else -> audio.health()
    }

    private fun partOf(part: MediaPart) = if (part == MediaPart.VIDEO) video else audio

    private fun pollVideo(now: Long, s: MediaHealthSample): Boolean {
        val runStart = s.videoRunStartedUs ?: return false
        val fault = s.videoFault?.takeIf { it.atUs >= runStart }
        val last = s.lastVideoFrameUs?.takeIf { it >= runStart }
        val sinceLast = now - (last ?: runStart)
        // A camera switch pauses the frames on purpose: the start grace from its request.
        val switchAt = s.videoSwitchStartedUs?.takeIf { it >= runStart }
        val switching = switchAt != null && now - switchAt <= START_GRACE_US
        val problem: String? = when {
            fault?.kind == VideoFault.Kind.NO_ENCODER -> fault.message
            fault != null && (last == null || last <= fault.atUs) && now - fault.atUs >= FAULT_CONFIRM_US -> describe(fault)
            switching -> null
            last == null && sinceLast > START_GRACE_US -> "the camera sent no picture"
            last != null && sinceLast > VIDEO_STALL_US -> "the camera stopped sending frames"
            else -> null
        }
        val healthy = last != null && sinceLast <= VIDEO_STALL_US && problem == null
        videoCameraProblem = fault == null || fault.kind == VideoFault.Kind.CAMERA
        return video.step(
            now = now,
            problem = problem,
            healthy = healthy,
            runStartUs = runStart,
            faultAtUs = fault?.atUs,
            graceUs = START_GRACE_US,
            restartable = fault?.kind != VideoFault.Kind.NO_ENCODER,
            // No restart that would compete with the switch (one from an earlier failure waits).
            hold = switching && problem == null,
            earlyOk = videoCameraProblem,
            freedAfterLoss = freedAfterLoss(s),
        )
    }

    private fun pollAudio(now: Long, s: MediaHealthSample): Boolean {
        audioOff = !s.audioWanted
        val runStart = s.audioRunStartedUs
        if (!s.audioWanted || runStart == null) {
            audioTaken = null
            audio.reset()
            return false
        }
        audioTaken = when {
            s.inCall -> "mic in use by a call"
            s.micSilenced && s.audioError == null -> "mic taken by another app"
            else -> null
        }
        val last = s.lastAudioFrameUs?.takeIf { it >= runStart }
        val sinceLast = now - (last ?: runStart)
        val problem: String? = when {
            s.audioError != null -> "microphone failed (${s.audioError.replaceFirstChar { it.lowercase() }})"
            last == null && sinceLast > AUDIO_START_GRACE_US -> "the microphone did not start"
            last != null && sinceLast > AUDIO_STALL_US -> "the microphone stopped sending audio"
            else -> null
        }
        val healthy = last != null && sinceLast <= AUDIO_STALL_US && problem == null
        return audio.step(
            now = now,
            problem = problem,
            healthy = healthy,
            runStartUs = runStart,
            faultAtUs = if (s.audioError != null) runStart else null,
            graceUs = AUDIO_START_GRACE_US,
            // A call holds the microphone: restarting would only fail until it ends.
            restartable = audioTaken == null,
        )
    }

    private fun describe(f: VideoFault): String = when (f.kind) {
        VideoFault.Kind.CAMERA -> f.message.replaceFirstChar { it.lowercase() }
        VideoFault.Kind.ENCODER -> "video encoder error"
        VideoFault.Kind.NO_ENCODER -> f.message
    }

    /** The failure / restart state machine of one half. */
    private class Part {
        var failed = false
        var reason = ""
        var sinceUs = 0L

        /** Backoff exponent: restarts since the part was last healthy for [HEALTHY_RESET_US]. */
        var attempts = 0

        /** Restarts in the current failure. */
        var episodeAttempts = 0
        var inFlight = false
        var lastRestartDoneUs: Long? = null
        var healthySinceUs: Long? = null
        var restartable = true

        /** The current run (since the last restart) has shown a problem itself. */
        var runProblem = false
        var restartsTotal = 0

        /** The last [step] held restarts back (a camera switch). */
        var held = false

        /** A "camera available" event (at [availableAtUs]) waits for the next restart, which is then early. */
        var availablePending = false
        var availableAtUs = 0L

        /**
         * Early restarts since the last restart on the normal backoff (or [HEALTHY_RESET_US] of
         * health); from one on, only an event after the run lost the camera counts ([cameraAvailable]).
         */
        var earlyInRow = 0

        /** The newest restart [step] asked for was an early one. */
        var lastEarly = false

        /** Failed, no restart in flight, and no restarted run that has not failed yet. */
        val down: Boolean get() = failed && !inFlight && (episodeAttempts == 0 || runProblem)

        fun reset() {
            failed = false
            reason = ""
            attempts = 0
            episodeAttempts = 0
            inFlight = false
            lastRestartDoneUs = null
            healthySinceUs = null
            restartable = true
            runProblem = false
            restartsTotal = 0
            held = false
            availablePending = false
            availableAtUs = 0L
            earlyInRow = 0
            lastEarly = false
        }

        /**
         * See [MediaWatchdog.onCameraAvailable]; [earlyOk]: the current trouble is a camera one;
         * [freedAfterLoss]: the current run lost the camera before this event (SWIRL-340).
         */
        fun cameraAvailable(atUs: Long, earlyOk: Boolean, freedAfterLoss: Boolean): CameraAvailableOutcome {
            if (!failed || !restartable || !earlyOk || earlyInRow >= MAX_EARLY_IN_ROW) return CameraAvailableOutcome.IGNORED
            if (earlyInRow > 0 && !freedAfterLoss) return CameraAvailableOutcome.IGNORED
            if (!availablePending) {
                availablePending = true
                availableAtUs = atUs
            }
            return if (!inFlight && !held && runProblem) CameraAvailableOutcome.RESTART_NOW else CameraAvailableOutcome.AFTER_CURRENT_RESTART
        }

        /** Returns true when the half must be restarted now. */
        fun step(
            now: Long,
            problem: String?,
            healthy: Boolean,
            runStartUs: Long,
            faultAtUs: Long?,
            graceUs: Long,
            restartable: Boolean,
            hold: Boolean = false,
            /** A "camera available" event may make the next restart early (see [cameraAvailable]). */
            earlyOk: Boolean = false,
            /** The run lost the camera and it was free again after that ([MediaWatchdog.freedAfterLoss]): early too. */
            freedAfterLoss: Boolean = false,
        ): Boolean {
            this.restartable = restartable
            held = hold
            if (problem != null && !inFlight) runProblem = true
            if (!failed && problem != null) {
                failed = true
                sinceUs = now
                episodeAttempts = 0
                healthySinceUs = null
            }
            if (failed && problem != null) reason = problem
            if (failed && problem == null && healthy && !inFlight) {
                failed = false
                healthySinceUs = now
                availablePending = false
            }
            if (!failed) {
                val since = healthySinceUs
                if (healthy && since == null) healthySinceUs = now
                if (!healthy) healthySinceUs = null
                if (since != null && now - since >= HEALTHY_RESET_US) {
                    attempts = 0
                    earlyInRow = 0
                }
                return false
            }
            if (!restartable || inFlight || hold) return false
            // Early: a free camera, and the current run has failed (not one still in its grace).
            val early = earlyOk && runProblem && earlyInRow < MAX_EARLY_IN_ROW &&
                ((availablePending && now >= availableAtUs) || freedAfterLoss)
            if (!early) {
                val base = when {
                    episodeAttempts == 0 -> sinceUs
                    faultAtUs != null -> maxOf(faultAtUs, lastRestartDoneUs ?: faultAtUs)
                    else -> runStartUs + graceUs
                }
                if (now < base + backoffUs(attempts)) return false
            }
            inFlight = true
            attempts++
            episodeAttempts++
            restartsTotal++
            // Any restart answers the event; only a restart on the backoff resets the early count.
            availablePending = false
            earlyInRow = if (early) earlyInRow + 1 else 0
            lastEarly = early
            return true
        }

        fun restartDone(now: Long) {
            inFlight = false
            lastRestartDoneUs = now
            runProblem = false
        }

        /**
         * "Restarting" until the newest run shows a problem of its own (an error, or no frames
         * within its grace); from then on that restart counts as failed.
         */
        fun health(): PartHealth {
            if (!failed) return PartHealth.Ok
            val waiting = episodeAttempts > 0 && !runProblem
            val restarting = restartable && (inFlight || waiting || episodeAttempts == 0)
            val failedAttempts = if (inFlight || waiting) episodeAttempts - 1 else episodeAttempts
            return PartHealth.Failed(reason, sinceUs, failedAttempts.coerceAtLeast(0), restarting, restartable)
        }
    }

    companion object {
        const val VIDEO_STALL_US = 1_000_000L
        const val START_GRACE_US = 3_000_000L
        const val FAULT_CONFIRM_US = 250_000L
        const val AUDIO_STALL_US = 1_000_000L
        const val AUDIO_START_GRACE_US = 5_000_000L
        const val BACKOFF_INITIAL_US = 500_000L
        const val BACKOFF_MAX_US = 10_000_000L
        const val HEALTHY_RESET_US = 10_000_000L

        /** Early restarts between two restarts on the backoff (SWIRL-340: one more after a quick re-take). */
        const val MAX_EARLY_IN_ROW = 2

        /** 0.5 s, 1 s, 2 s, 4 s, 8 s, then 10 s. */
        fun backoffUs(attempts: Int): Long =
            if (attempts >= 5) BACKOFF_MAX_US else minOf(BACKOFF_MAX_US, BACKOFF_INITIAL_US shl attempts)
    }
}
