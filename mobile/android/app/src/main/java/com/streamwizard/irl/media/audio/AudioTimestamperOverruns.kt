package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.ANCHOR_SLACK_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.FALLBACK_WINDOW_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OFFSET_GAIN
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OVERRUN_CONFIRM
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OVERRUN_HOLD_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OVERRUN_TRACK_GAIN
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OVERRUN_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.ROUTE_SETTLE_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.STEP_US
import kotlin.math.roundToLong

// [AudioTimestamper]: anchor validation, the overrun detector and the anchor offset (move-only split, SWIRL-447).

/**
 * One sample of anchored minus read-time ([sample]): averaged (first evenly, then with
 * [OFFSET_GAIN]); not while the anchors jump (the fallback window lags behind a loss) or
 * shortly after a confirmed jump or route change.
 */
internal fun AudioTimestamper.learnOffset(sample: Double, nowUs: Long) {
    if (jumpSign != 0 || nowUs < offsetPausedUntilUs) return
    offsetSamples++
    anchorOffsetUs = if (anchorOffsetUs.isNaN() || offsetSamples == 1) sample else anchorOffsetUs + (sample - anchorOffsetUs) * maxOf(1.0 / offsetSamples, OFFSET_GAIN)
}

/** Capture time of frame [start] from the anchor, or NaN if the anchor is implausible. */
internal fun AudioTimestamper.validate(framePosition: Long, timeUs: Long, start: Long, count: Int, readReturnUs: Long): Double {
    val startUs = timeUs + (start - framePosition) * usPerFrame
    val latency = readReturnUs - (startUs + count * usPerFrame)
    if (timeUs <= 0 || latency < -ANCHOR_SLACK_US || latency > maxLatencyUs) {
        if (anchorsRejected++ < 5 || anchorsRejected % 1_000 == 0L) {
            log("audio timestamp rejected: latency ${(latency / 1000).roundToLong()} ms (pos $framePosition, read $start+$count)")
        }
        return Double.NaN
    }
    anchorsAccepted++
    latestLatencyUs = latency.roundToLong()
    return startUs
}

/**
 * The overrun detector (see the class comment), for one accepted anchor. True when this anchor
 * confirms an overrun (a forward jump that held); [lossStepUs] is then the mean of
 * [modelErrorUs] (the anchor's measurement minus the model, NaN if there was none) over the
 * jump's anchors.
 *
 * Within [ROUTE_SETTLE_US] of a route change a forward jump is a loss only as far as the read
 * times ([readFrame0Us], this read's read-time estimate of frame 0) jumped too: lost samples
 * move both, a new latency report moves only the anchors. [lossStepUs] is then that loss, and
 * the rest of the jump is slewed to ([slewLarge]).
 */
internal fun AudioTimestamper.trackOverruns(framePosition: Long, timeUs: Long, modelErrorUs: Double, readFrame0Us: Double, nowUs: Long): Boolean {
    val frame0 = timeUs - framePosition * usPerFrame
    if (frame0RefUs.isNaN()) {
        frame0RefUs = frame0
        return false
    }
    val d = frame0 - frame0RefUs
    val sign = if (d > OVERRUN_US) 1 else if (d < -OVERRUN_US) -1 else 0
    if (sign == 0) {
        jumpSign = 0
        frame0RefUs += d * OVERRUN_TRACK_GAIN // follows the clock drift
        return false
    }
    if (sign != jumpSign) {
        jumpSign = sign
        jumpStartUs = timeUs
        jumpCount = 0
        jumpSmallestUs = d
        jumpModelErrorSumUs = 0.0
        // The window is still mostly from before the jump: its earliest is the old read time.
        jumpReadPreUs = fallbackFrame0Min()
        jumpReadMinUs = readFrame0Us
    }
    jumpCount++
    jumpModelErrorSumUs += modelErrorUs
    jumpReadMinUs = minOf(jumpReadMinUs, readFrame0Us)
    // The part of the jump that held throughout (the smallest magnitude seen).
    if (sign > 0) jumpSmallestUs = minOf(jumpSmallestUs, d) else jumpSmallestUs = maxOf(jumpSmallestUs, d)
    if (jumpCount < OVERRUN_CONFIRM || timeUs - jumpStartUs < OVERRUN_HOLD_US) return false
    val route = inRouteSettle(nowUs)
    var confirmed = false
    if (sign > 0 && route) {
        val readJumpUs = jumpReadMinUs - jumpReadPreUs
        val lostUs = if (readJumpUs > OVERRUN_US) minOf(readJumpUs, jumpSmallestUs) else 0.0
        if (lostUs > 0) {
            overruns++
            overrunLostUs += lostUs.roundToLong()
            lossStepUs = lostUs
            confirmed = lostUs > STEP_US // smaller losses are slewed, as on the normal path
        }
        log(
            "audio anchors moved ${ms(jumpSmallestUs)} ms at a route change, read times ${ms(readJumpUs)} ms: " +
                "${ms(lostUs)} ms of samples lost before frame $framePosition, the rest is slewed",
        )
        slewLarge = true
    } else if (sign > 0) {
        lossStepUs = jumpModelErrorSumUs / jumpCount
        overruns++
        overrunLostUs += jumpSmallestUs.roundToLong()
        confirmed = true
        log("audio overrun: ${(jumpSmallestUs / 1000).roundToLong()} ms of samples lost before frame $framePosition")
    } else {
        // Anchors moved back: a timestamp change, not a loss.
        log("audio anchors moved back ${(-jumpSmallestUs / 1000).roundToLong()} ms${if (route) " at a route change" else ""}, new reference")
    }
    if (route) {
        routeRebase = true
        offsetSamples = 0 // the anchor offset changed: learn it anew
    }
    // The fallback window lags a forward jump by up to its length.
    if (sign > 0) offsetPausedUntilUs = maxOf(offsetPausedUntilUs, nowUs + FALLBACK_WINDOW_US)
    frame0RefUs += jumpSmallestUs
    jumpSign = 0
    return confirmed
}
