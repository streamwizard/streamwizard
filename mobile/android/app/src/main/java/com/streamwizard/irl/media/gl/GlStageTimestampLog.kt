package com.streamwizard.irl.media.gl

import android.os.SystemClock
import android.util.Log

/**
 * Logs the camera timestamp of the first [FRAMES] frames of each GL stage input that go to the
 * encoder, with its age on BOOTTIME and MONOTONIC, to see which clock the camera gives a new input
 * (SWIRL-384). Frames dropped before the first one are counted, and the first of them is shown on
 * line #1. GL thread only.
 */
internal class GlStageTimestampLog {
    private var logged = FRAMES
    private var droppedDark = 0
    private var droppedPaused = 0
    private var firstDroppedNs: Long? = null

    /** A new input: log its first frames. */
    fun reset() {
        logged = 0
        droppedDark = 0
        droppedPaused = 0
        firstDroppedNs = null
    }

    /** A frame not swapped to the encoder: black ([dark]) or the encoder is paused. */
    fun dropped(timestampNs: Long, dark: Boolean) {
        if (logged != 0) return
        if (dark) droppedDark++ else droppedPaused++
        if (firstDroppedNs == null) firstDroppedNs = timestampNs
    }

    fun toEncoder(timestampNs: Long) {
        if (logged >= FRAMES) return
        logged++
        var line = "input frame #$logged camera ts $timestampNs ns, ${ages(timestampNs)}, to encoder"
        if (logged == 1) {
            line += " (before it: $droppedDark dropped dark, $droppedPaused dropped paused" +
                (firstDroppedNs?.let { ", first dropped ts $it ns, ${ages(it)}" } ?: "") + ")"
        }
        Log.i("SwirlGl", line)
    }

    private fun ages(timestampNs: Long) =
        "age boottime ${(SystemClock.elapsedRealtimeNanos() - timestampNs) / 1_000_000} ms, " +
            "age monotonic ${(System.nanoTime() - timestampNs) / 1_000_000} ms"

    private companion object {
        const val FRAMES = 3
    }
}
