package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType

/**
 * Measures a camera switch to another camera id and, where the encoder stays, asks it for a
 * keyframe with the new camera's first frame (SWIRL-107). Two ways to arm it:
 *
 * - [armForNewEncoder] (a switch while an encoder runs: the pipeline gives the new camera a new
 *   encoder): the switch ends at the first encoded picture that reaches the fan-out ([onFrame],
 *   after the [VideoTimestampGuard]). A new encoder opens with CONFIG + keyframe, so nothing is
 *   requested.
 * - [arm] (a camera reopened on the running surfaces, preview only): the first [onCaptureStarted]
 *   after it (the new camera's first exposure) requests one keyframe and ends the switch.
 *   Requesting at that moment, not at the switch request, makes sure the keyframe is a picture
 *   of the new camera: the old camera's last frames may still be in the encoder's input queue.
 *
 * Either way the duration is measured from the switch request. Called on the switch, camera and
 * encoder threads; reads are safe from any thread.
 */
class SwitchKeyframeTrigger(
    private val requestKeyframe: () -> Unit,
    private val clockUs: () -> Long,
    /** [encoded]: measured to the first encoded picture (else to the first exposure). */
    private val onSwitched: (durationUs: Long, encoded: Boolean) -> Unit = { _, _ -> },
) : EncodedFrameSink {
    private var armedAtUs: Long? = null
    private var untilEncoded = false

    /** From the switch request to its end ([armForNewEncoder] / [arm]), of the latest switch. */
    @Volatile var lastSwitchUs: Long? = null
        private set

    /** Whether [lastSwitchUs] runs to the first encoded picture (a new encoder). */
    @Volatile var lastSwitchEncoded = false
        private set

    @Volatile var switches = 0
        private set

    /** A camera reopened on the running surfaces; [sinceUs]: when the switch was asked for. */
    @Synchronized
    fun arm(sinceUs: Long = clockUs()) {
        armedAtUs = sinceUs
        untilEncoded = false
    }

    /**
     * A switch that gives the new camera a new encoder; arm it after the old encoder stopped (its
     * last frames must not end the switch), before the new one starts.
     */
    @Synchronized
    fun armForNewEncoder(sinceUs: Long = clockUs()) {
        armedAtUs = sinceUs
        untilEncoded = true
    }

    /** Forgets an unfinished switch (a new stream, or a watchdog restart replaces the run). */
    @Synchronized
    fun disarm() {
        armedAtUs = null
    }

    /** The camera started an exposure (`onCaptureStarted`). */
    fun onCaptureStarted() {
        val duration = synchronized(this) {
            if (untilEncoded) return
            val since = armedAtUs ?: return
            armedAtUs = null
            clockUs() - since
        }
        requestKeyframe()
        finish(duration, encoded = false)
    }

    /** Every encoded frame (fan-out); the first picture after [armForNewEncoder] ends the switch. */
    override fun onFrame(frame: EncodedFrame) {
        if (!frame.type.isPicture) return
        val duration = synchronized(this) {
            if (!untilEncoded) return
            val since = armedAtUs ?: return
            armedAtUs = null
            clockUs() - since
        }
        finish(duration, encoded = true)
    }

    private fun finish(durationUs: Long, encoded: Boolean) {
        lastSwitchEncoded = encoded
        lastSwitchUs = durationUs
        switches++
        onSwitched(durationUs, encoded)
    }
}

/**
 * Keeps video capture timestamps strictly increasing on their way to the sinks (SWIRL-107: a
 * camera switch must not make them go back). A new camera (and its new encoder) normally continues
 * on the same clock (BOOTTIME, `TIMESTAMP_BASE_REALTIME` on API 33+), later than the old camera's
 * last frame because opening it takes hundreds of milliseconds; this is the safety net for a
 * camera whose clock is behind.
 *
 * A picture whose timestamp is not after the previous picture's is dropped, and so is every
 * delta after it until the next keyframe (a delta without its reference would not decode); the
 * encoder is asked for a keyframe once per such gap. A `CONFIG` passes when it is after the last
 * picture (it carries its keyframe's timestamp). Audio passes untouched. Called by the video
 * encoder's thread (one encoder at a time).
 */
class VideoTimestampGuard(
    private val downstream: EncodedFrameSink,
    private val requestKeyframe: () -> Unit,
) : EncodedFrameSink {
    private var lastPictureTsUs = Long.MIN_VALUE
    private var waitingForKey = false

    /** Video frames dropped for a timestamp at or before the previous picture (or after such a drop). */
    @Volatile var dropped = 0L
        private set

    @Synchronized
    override fun onFrame(frame: EncodedFrame) {
        if (frame.type.isAudio) {
            downstream.onFrame(frame)
            return
        }
        val after = frame.captureTsUs > lastPictureTsUs
        val pass = when (frame.type) {
            FrameType.CONFIG -> after
            FrameType.KEY -> after
            else -> after && !waitingForKey
        }
        if (!pass) {
            dropped++
            if (!waitingForKey) {
                waitingForKey = true
                requestKeyframe()
            }
            return
        }
        if (frame.type == FrameType.KEY) waitingForKey = false
        if (frame.type.isPicture) lastPictureTsUs = frame.captureTsUs
        downstream.onFrame(frame)
    }
}
