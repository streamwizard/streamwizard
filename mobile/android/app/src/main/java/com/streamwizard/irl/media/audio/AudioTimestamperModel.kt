package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.MAX_DRIFT_PPM
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.MAX_SLEW_PPM
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.MAX_STEP_HOLD_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.MIN_DRIFT_SPAN_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.OVERRUN_HOLD_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.PHASE_HORIZON_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.REANCHOR_US
import com.streamwizard.irl.media.audio.AudioTimestamper.Companion.STEP_US
import kotlin.math.abs
import kotlin.math.roundToLong

// [AudioTimestamper]: the timestamp model updates (move-only split, SWIRL-447).

/**
 * The model update on the BOOTTIME path. A measurement more than [STEP_US] later than the model
 * steps it only once the overrun detector confirms a loss ([lossConfirmed], after
 * [OVERRUN_HOLD_US]): real losses keep the anchors late for good, a late anchor from a
 * scheduling hiccup is back within a few reads. Until then the update is held and retried on
 * every read, so the first anchor that is back on the model does the update and a short
 * excursion moves nothing. If the anchors stay late for [MAX_STEP_HOLD_US] without a confirmed
 * loss, the model steps anyway (the anchors win, as on the other paths).
 */
internal fun AudioTimestamper.updateFromAnchor(frame: Long, measured: Double, nowUs: Long, lossConfirmed: Boolean) {
    if (!hasModel) return update(frame, measured, nowUs, force = true)
    // While a step is held, lastUpdateUs stays put, so the update stays due.
    val due = nowUs - lastUpdateUs >= REANCHOR_US
    if (!due && !lossConfirmed) return
    val error = measured - model(frame)
    if (error > STEP_US && !lossConfirmed && !slewLarge) {
        if (holdSinceUs == Long.MIN_VALUE) {
            holdSinceUs = nowUs
            holdMaxErrorUs = error
            heldSteps++
            if (logHold()) log("audio timestamps: measurement ${(error / 1000).roundToLong()} ms late at frame $frame, step held until an overrun confirms it (#$heldSteps)")
        } else {
            holdMaxErrorUs = maxOf(holdMaxErrorUs, error)
        }
        if (nowUs - holdSinceUs < MAX_STEP_HOLD_US) return
        if (inRouteSettle(nowUs)) {
            slewLarge = true
            log("audio timestamps: still ${(error / 1000).roundToLong()} ms late after ${(nowUs - holdSinceUs) / 1000} ms at a route change, slewing")
        } else {
            log("audio timestamps: still ${(error / 1000).roundToLong()} ms late after ${(nowUs - holdSinceUs) / 1000} ms without an overrun, stepping")
        }
    } else if (holdSinceUs != Long.MIN_VALUE && error <= STEP_US && logHold()) {
        log("audio timestamps: late measurement (up to ${(holdMaxErrorUs / 1000).roundToLong()} ms) gone after ${(nowUs - holdSinceUs) / 1000} ms, not stepped (#$heldSteps)")
    }
    holdSinceUs = Long.MIN_VALUE
    if (error > STEP_US && lossConfirmed && lossStepUs > 0) { // NaN: no model error for every anchor
        // By the model's mean error over the anchors that confirmed the loss: one anchor
        // carries its own jitter. (At a route change: by the loss the read times confirm.)
        lastUpdateUs = nowUs
        lastErrorUs = error
        stepTo(frame, model(frame) + lossStepUs, "overrun")
    } else if (due || (error > STEP_US && !slewLarge)) {
        update(frame, measured, nowUs, force = true)
    }
}

internal fun AudioTimestamper.logHold() = heldSteps <= 20 || heldSteps % 100 == 0L

/** Drops a held step (the path changed: its own update decides). */
internal fun AudioTimestamper.endHold() {
    holdSinceUs = Long.MIN_VALUE
}

/** A forward step of the model: frame [frame] was captured at [ts] (a gap, counted in [steps]). */
internal fun AudioTimestamper.stepTo(frame: Long, ts: Double, why: String) {
    steps++
    log("audio timestamps: stepped forward ${((ts - model(frame)) / 1000).roundToLong()} ms at frame $frame ($why)")
    refFrame = frame
    refTs = ts
    slope = usPerFrame * (1 + driftPpm / 1e6)
    resetBaseline(frame, ts)
}

internal fun AudioTimestamper.resetBaseline(frame: Long, ts: Double) {
    baseFrame = frame
    baseTs = ts
    driftMeasured = false
}

internal fun AudioTimestamper.update(frame: Long, measured: Double, nowUs: Long, force: Boolean) {
    if (!hasModel) {
        hasModel = true
        refFrame = frame
        refTs = measured
        slope = usPerFrame
        resetBaseline(frame, measured)
        lastUpdateUs = nowUs
        log("audio timestamps: first anchor via $path at frame $frame")
        return
    }
    if (!force && nowUs - lastUpdateUs < REANCHOR_US) return
    lastUpdateUs = nowUs

    val predicted = model(frame)
    val error = measured - predicted
    lastErrorUs = error
    // No step while large errors are slewed (a path change or a route change's anchor shift),
    // nor on the read-time fallback shortly after a route change (a changed latency there
    // looks like a loss).
    if (error > STEP_US && !slewLarge && !inRouteSettle(nowUs)) {
        stepTo(frame, measured, "samples lost?")
        return
    }
    val clean = abs(error) <= STEP_US
    if (clean) slewLarge = false

    val spanFrames = frame - baseFrame
    // Only clean measurements give drift: one that is still being slewed to is off by its error.
    if (clean && spanFrames * usPerFrame >= MIN_DRIFT_SPAN_US) {
        val ppm = ((measured - baseTs) / (spanFrames * usPerFrame) - 1) * 1e6
        if (abs(ppm) <= MAX_DRIFT_PPM) {
            driftPpm = ppm
            driftMeasured = true
        } else {
            log("audio timestamps: implausible drift ${ppm.roundToLong()} ppm ignored, new baseline")
            resetBaseline(frame, measured)
        }
    }
    if (abs(error) > STEP_US) log("audio timestamps: slewing ${(error / 1000).roundToLong()} ms")
    val phasePpm = (error / PHASE_HORIZON_US * 1e6).coerceIn(-MAX_SLEW_PPM, MAX_SLEW_PPM)
    refTs = predicted
    refFrame = frame
    slope = usPerFrame * (1 + (driftPpm + phasePpm) / 1e6)
}
