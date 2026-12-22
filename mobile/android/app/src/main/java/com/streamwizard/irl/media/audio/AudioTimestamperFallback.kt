package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.FALLBACK_CAPACITY
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.FALLBACK_WINDOW_US

// [AudioTimestamper]: the read-time fallback window (move-only split, SWIRL-447).

/** The read-time fallback's measurement of frame [frame], on the anchored timeline when known. */
internal fun AudioTimestamper.fallbackMeasurement(frame: Long): Double = fallbackEstimate(frame) + if (anchorOffsetUs.isNaN()) 0.0 else anchorOffsetUs

internal fun AudioTimestamper.addFallback(returnUs: Long, frame0Us: Double) {
    // Drop entries older than the window (always keep the newest), and the oldest when full.
    while (fbSize > 0 && (fbSize == FALLBACK_CAPACITY || returnUs - fbReturnUs[fbHead] > FALLBACK_WINDOW_US)) {
        fbHead = (fbHead + 1) % FALLBACK_CAPACITY
        fbSize--
    }
    val i = (fbHead + fbSize) % FALLBACK_CAPACITY
    fbReturnUs[i] = returnUs
    fbFrame0Us[i] = frame0Us
    fbSize++
}

internal fun AudioTimestamper.fallbackEstimate(frame: Long): Double = fallbackFrame0Min() + frame * usPerFrame

/** The earliest read-time estimate of frame 0 in the window. */
internal fun AudioTimestamper.fallbackFrame0Min(): Double {
    var min = Double.POSITIVE_INFINITY
    for (k in 0 until fbSize) {
        val v = fbFrame0Us[(fbHead + k) % FALLBACK_CAPACITY]
        if (v < min) min = v
    }
    return min
}
