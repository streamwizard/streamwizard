package com.streamwizard.irl.media

import com.streamwizard.irl.media.gl.StreamCover

/**
 * SWIRL-379: the stream's [cover], and the gate that keeps the camera out of the stream while a
 * cover is on and no GL stage draws it (GL bypass, or a stage that did not start). While cut,
 * every encoded video frame captured at or after the cut is dropped. Every decision ([setCover],
 * [settle], [started]) and every frame ([guard]) runs under this object's monitor, so a tap can
 * never land between a check and a lift.
 *
 * A lift after drops passes video again only from the next [FrameType.CONFIG] (sent before each
 * keyframe) and asks the encoder for a keyframe ([requestKeyframe]): the deltas after a gap point
 * at pictures viewers never got. Each encoder gets its own sink ([guard]); a late frame of an
 * older encoder never passes.
 */
internal class CoverFrameGate(private val requestKeyframe: () -> Unit, private val log: (String) -> Unit = {}) {
    @Volatile var cover = StreamCover.None
        private set

    /** The capture time (µs, [CaptureClock]) from which video is dropped; null: open. */
    @Volatile var cutFromUs: Long? = null
        private set

    /** Video frames dropped since the last lift. */
    @Volatile var dropped = 0L
        private set

    private var waitForConfig = false
    private var epoch = 0

    /** Any thread: the cover is now [cover]; on while no stage draws it ([stageDraws], read inside the monitor): cut at [nowUs]. */
    @Synchronized
    fun setCover(cover: StreamCover, nowUs: Long, stageDraws: () -> Boolean) {
        this.cover = cover
        if (cover != StreamCover.None && !stageDraws()) cutAt(nowUs)
    }

    /**
     * Under the pipeline's lock: no cover, or a stage that draws it: the gate opens (false).
     * True: a cover is on and no stage draws it; the caller restarts with the stage if it can.
     */
    @Synchronized
    fun settle(stageDraws: Boolean): Boolean {
        if (cover == StreamCover.None || stageDraws) {
            lift()
            return false
        }
        return true
    }

    /** Under the pipeline's lock, a video start: with a stage or without a cover open (a leftover cut too), else cut at [nowUs]. */
    @Synchronized
    fun started(stageDraws: Boolean, nowUs: Long) {
        if (stageDraws || cover == StreamCover.None) lift() else cutAt(nowUs)
    }

    /** A new encoder's sink into [downstream]: from now on only its frames may pass. */
    @Synchronized
    fun guard(downstream: EncodedFrameSink): EncodedFrameSink {
        val mine = ++epoch
        return EncodedFrameSink { if (pass(it, mine)) downstream.onFrame(it) }
    }

    @Synchronized
    internal fun pass(frame: EncodedFrame, sinkEpoch: Int): Boolean {
        if (frame.type.isAudio) return true
        if (sinkEpoch != epoch) return false
        val cut = cutFromUs
        val pass = when {
            cut != null && frame.captureTsUs >= cut -> false
            waitForConfig -> frame.type == FrameType.CONFIG
            else -> true
        }
        if (!pass) dropped++ else if (frame.type == FrameType.CONFIG) waitForConfig = false
        return pass
    }

    private fun cutAt(nowUs: Long) {
        // An earlier cut stays: the earliest wins.
        if (cutFromUs == null) {
            cutFromUs = nowUs
            dropped = 0 // only frames this cut drops count for the lift
        }
    }

    private fun lift() {
        // No cut: nothing of this encoder was dropped for a cover, so no keyframe wait.
        if (cutFromUs == null) return
        cutFromUs = null
        if (dropped == 0L) return
        log("cover gate open after $dropped video frames dropped; video again from the next keyframe")
        dropped = 0
        waitForConfig = true
        requestKeyframe()
    }
}
