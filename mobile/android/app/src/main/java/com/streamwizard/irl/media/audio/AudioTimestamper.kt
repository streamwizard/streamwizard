package com.streamwizard.irl.media.audio

import kotlin.math.roundToLong

/**
 * Capture timestamps (CLOCK_BOOTTIME µs) for microphone PCM (architecture §3.4, audio).
 *
 * The timestamp of a PCM buffer is the capture time of its first sample. It comes from a linear
 * model `ts(n) = refTs + (n - refFrame) * slope` over the running frame count `n` (frames read
 * since start). The model is corrected from measurements of where frame `n` really was:
 *
 * - **BOOTTIME path** (preferred): `AudioRecord.getTimestamp(ts, TIMEBASE_BOOTTIME)` gives an
 *   anchor (framePosition ↔ BOOTTIME), so frame `n` was captured at
 *   `anchor.time + (n - anchor.framePosition) / rate`. An anchor is rejected when it implies
 *   that data was read before it was captured, or more than [maxLatencyUs] after.
 * - **Read-time fallback** while no valid anchor exists: `read return time − buffered duration`,
 *   i.e. the newest sample was captured no later than the read returned. Scheduling delay only
 *   makes that later, so the earliest estimate over the last [FALLBACK_WINDOW_US] is used. On its
 *   own it ignores the input latency, so it is late by that much. While anchors are valid, the
 *   difference between the two (anchored minus read-time, about minus the input latency) is
 *   learned ([anchorOffsetUs]), and the fallback adds it: after anchors were seen, the fallback
 *   is on the anchored timeline instead of the input latency late. Without any anchor so far it
 *   stays late by the input latency (the platform has no reliable latency figure to subtract).
 *
 * At start, buffers wait up to [waitForAnchorUs] for the first anchor (the model then stamps them
 * retroactively); after that the fallback starts and the BOOTTIME path takes over whenever anchors
 * become valid. A path change mid-stream never steps the timestamps: whatever difference remains
 * between the model and the new path's measurement is slewed like any other phase error, however
 * large (SWIRL-191).
 *
 * **Route changes.** [onRouteChanged] (a microphone or headset plugged in or out) says the input
 * latency may change. For [ROUTE_SETTLE_US] after it, a forward jump of the anchors only counts as
 * lost samples as far as the read times jumped too (lost samples move both; a changed latency
 * report moves only the anchors); the rest is a new anchor offset, slewed to, not stepped. On the
 * read-time fallback, which cannot tell a loss from a changed latency, nothing is stepped in that
 * time. The anchored minus read-time offset is learned anew.
 *
 * Every [REANCHOR_US] the model is compared with a fresh measurement:
 *
 * - The slope follows the measured audio clock drift (sample clock vs BOOTTIME, [driftPpm]),
 *   estimated over the longest clean baseline.
 * - The phase error is slewed out over [PHASE_HORIZON_US], bounded by [MAX_SLEW_PPM].
 * - An error later than [STEP_US] means samples were lost (overrun) or the first estimate was
 *   early: the model steps forward to the measurement (a gap, counted in [steps]). On the
 *   BOOTTIME path (apart from the switch to it) one late anchor is no proof: the S24 delivers an
 *   accepted anchor 10-11 ms late now and then without losing a sample. There the step waits
 *   until the overrun detector (below) confirms the loss, and the update is retried on every read
 *   meanwhile ([heldSteps]); an excursion that is gone first moves nothing. After
 *   [MAX_STEP_HOLD_US] without a confirmation the model steps anyway.
 * - Larger errors in the other direction are slewed too, never stepped: output timestamps never
 *   go backwards and are strictly increasing.
 *
 * **Overruns.** Separately from the model, every accepted anchor gives the BOOTTIME of client
 * frame 0, `anchor.time − anchor.framePosition / rate`. It only moves with the clock drift
 * (microseconds per second), until the device drops samples the client did not read (an
 * AudioRecord overrun): then it jumps forward by the lost duration, for good. A forward jump of
 * more than [OVERRUN_US] that holds for [OVERRUN_HOLD_US] (and [OVERRUN_CONFIRM] anchors) is
 * counted in [overruns] (lost time in [overrunLostUs]). Shorter excursions of a few ms are
 * timestamp noise: the S24's anchors show +3 ms for ~0.4 s now and then. Only the BOOTTIME path
 * can see overruns.
 *
 * **Mic delay** (SWIRL-197). An external microphone can deliver its sound later than the anchors
 * know (the delay is after the point where `getTimestamp` measures). [setMicDelay] gives that
 * delay for the current route; it is subtracted from the output only, never from the model, so
 * the model's slewing, steps, hold and overrun detection see the same measurements as without it.
 * A change takes effect at the frame that was next to read when it was set (at a route change:
 * where the timestamps re-learn their anchor offset), as one step, never slewed:
 *
 * - smaller (external mic → phone): the output steps forward by the difference, a gap like an
 *   overrun's (counted in [micDelaySteps], not in [steps] or [clamped]);
 * - larger (phone → external mic): the new mic's first frames cover a time the old mic's last
 *   frames already covered. Those buffers are dropped ([next] returns [DROPPED]; frames in
 *   [micDelayDroppedFrames]) until one starts at or after the end of the last stamped buffer, so
 *   the output stays strictly increasing without overlap (with a gap below one buffer).
 *
 * **Skipped buffers.** Buffers are stamped in read order. A buffer that the caller drops before
 * stamping (no model yet and no room to keep it) is passed to [skip], so the next stamp is still
 * the capture time of the right frame.
 *
 * Pure logic: no Android, no clocks, and no allocation per read (the capture thread calls
 * [onRead] and [next] for every buffer). Not thread-safe (the capture thread owns it).
 */
class AudioTimestamper(
    val sampleRate: Int,
    private val waitForAnchorUs: Long = 500_000,
    internal val maxLatencyUs: Long = 1_000_000,
    internal val log: (String) -> Unit = {},
) {
    init {
        require(sampleRate > 0)
    }

    enum class Path {
        /** No estimate yet; buffers wait (see [ready]). */
        WAITING,

        /** `AudioRecord.getTimestamp` on TIMEBASE_BOOTTIME. */
        BOOTTIME_TIMESTAMP,

        /** Read return time minus buffered duration. */
        READ_TIME_FALLBACK,
    }

    /** One `AudioTimestamp` reading: frame [framePosition] was captured at [timeUs] (BOOTTIME). */
    data class Anchor(val framePosition: Long, val timeUs: Long)

    internal val usPerFrame = 1_000_000.0 / sampleRate

    var path = Path.WAITING
        private set

    /** Audio sample clock vs BOOTTIME in ppm: positive means the samples take longer than nominal. */
    var driftPpm = 0.0
        internal set

    /** Whether [driftPpm] is measured (a long enough baseline) rather than the initial 0. */
    var driftMeasured = false
        internal set

    /** Measured minus modelled time at the last model update, µs. */
    var lastErrorUs = 0.0
        internal set

    /** Read return time minus capture time of the newest sample read, from the last valid anchor. */
    val inputLatencyUs: Long? get() = latestLatencyUs.takeIf { it != Long.MIN_VALUE }

    /** [inputLatencyUs] without boxing: [Long.MIN_VALUE] until the first valid anchor. */
    var latestLatencyUs = Long.MIN_VALUE
        internal set

    var anchorsAccepted = 0L
        internal set
    var anchorsRejected = 0L
        internal set

    /** Forward steps of the model (lost samples). */
    var steps = 0L
        internal set

    /**
     * Times a BOOTTIME measurement was more than [STEP_US] late and the step waited for the overrun
     * detector (most end without a step: a late anchor, not lost samples).
     */
    var heldSteps = 0L
        internal set

    /** Times the output had to be pushed forward to keep timestamps strictly increasing. */
    var clamped = 0L
        private set

    /** Frames read so far (the index of the first frame of the next read). */
    var framesRead = 0L
        private set

    /** Frames stamped so far by [next] or passed over by [skip]. */
    var framesStamped = 0L
        private set

    /** Overruns seen in the anchors: samples the device lost before the client read them. */
    var overruns = 0L
        internal set

    /** Total duration lost in [overruns], µs. */
    var overrunLostUs = 0L
        internal set

    /**
     * Anchored minus read-time model in µs (about minus the input latency), learned from valid
     * anchors; NaN until the first. The read-time fallback adds it.
     */
    var anchorOffsetUs = Double.NaN
        internal set

    /** Path changes after the first model (BOOTTIME ↔ read-time fallback). */
    var pathChanges = 0L
        private set

    /** [onRouteChanged] calls. */
    var routeChanges = 0L
        private set

    /** The mic delay subtracted from the output now, µs ([setMicDelay]). */
    var micDelayUs = 0L
        private set

    /** Mic delay changes applied to the output (steps of the output, see the class comment). */
    var micDelaySteps = 0L
        private set

    /** Frames dropped at mic delay increases (their time was already covered). */
    var micDelayDroppedFrames = 0L
        private set

    /** True once buffers can be stamped. */
    val ready: Boolean get() = hasModel

    internal var hasModel = false
    internal var refFrame = 0L
    internal var refTs = 0.0
    internal var slope = usPerFrame
    private var lastOutUs = Long.MIN_VALUE

    // End of the last stamped buffer (its first sample's time plus its duration).
    private var lastOutEndUs = Long.MIN_VALUE

    // A mic delay waiting for frame [pendingDelayFrame] (-1: none), and after an increase the time
    // before which buffers are dropped (Long.MIN_VALUE: none).
    private var pendingDelayUs = 0L
    private var pendingDelayFrame = -1L
    private var dropBeforeUs = Long.MIN_VALUE

    private var firstReadUs = Long.MIN_VALUE
    internal var lastUpdateUs = Long.MIN_VALUE
    private var lastValidAnchorUs = Long.MIN_VALUE

    // Clean baseline for the drift estimate: (frame, measured time), reset on steps and path changes.
    internal var baseFrame = 0L
    internal var baseTs = 0.0

    // Read-time fallback: ring of (read return time, time of frame 0 under zero latency).
    internal val fbReturnUs = LongArray(FALLBACK_CAPACITY)
    internal val fbFrame0Us = DoubleArray(FALLBACK_CAPACITY)
    internal var fbHead = 0
    internal var fbSize = 0

    // Overrun detector: reference BOOTTIME of client frame 0, and a pending forward jump.
    internal var frame0RefUs = Double.NaN
    internal var jumpSign = 0
    internal var jumpStartUs = 0L
    internal var jumpCount = 0
    internal var jumpSmallestUs = 0.0
    internal var jumpModelErrorSumUs = 0.0
    internal var lossStepUs = Double.NaN

    // Read-time frame-0 estimates around a pending jump: the window's earliest when it began, and
    // the earliest since (route changes: did the read times jump too?).
    internal var jumpReadPreUs = 0.0
    internal var jumpReadMinUs = 0.0

    // A forward step held on the BOOTTIME path until the overrun detector confirms it.
    internal var holdSinceUs = Long.MIN_VALUE
    internal var holdMaxErrorUs = 0.0

    // Learning of [anchorOffsetUs]: samples since (re)start, and no learning before this time.
    internal var offsetSamples = 0
    internal var offsetPausedUntilUs = Long.MIN_VALUE

    // Large errors (over STEP_US) are slewed, not stepped or held, until an update finds the model
    // within STEP_US of the measurement: after a path change or an anchor shift at a route change.
    internal var slewLarge = false
    private var routeChangeUs = Long.MIN_VALUE

    // A route change's anchor shift was confirmed: the drift baseline restarts on the new anchors.
    internal var routeRebase = false

    /**
     * Registers one read of [count] frames that returned at [readReturnUs] (BOOTTIME), with the
     * [anchor] `getTimestamp` gave right after it (null if it failed).
     */
    fun onRead(count: Int, readReturnUs: Long, anchor: Anchor?) {
        if (anchor == null) onRead(count, readReturnUs, false, 0, 0) else onRead(count, readReturnUs, true, anchor.framePosition, anchor.timeUs)
    }

    /**
     * [onRead] without an [Anchor] object: [hasAnchor] says whether `getTimestamp` succeeded, and
     * then frame [anchorFramePosition] was captured at [anchorTimeUs].
     */
    fun onRead(count: Int, readReturnUs: Long, hasAnchor: Boolean, anchorFramePosition: Long, anchorTimeUs: Long) {
        require(count > 0)
        val start = framesRead
        framesRead += count
        if (firstReadUs == Long.MIN_VALUE) firstReadUs = readReturnUs

        val readFrame0Us = readReturnUs - framesRead * usPerFrame
        addFallback(readReturnUs, readFrame0Us)

        val fromAnchor = if (hasAnchor) validate(anchorFramePosition, anchorTimeUs, start, count, readReturnUs) else Double.NaN
        val valid = !fromAnchor.isNaN()
        var lossConfirmed = false
        if (valid) {
            lastValidAnchorUs = readReturnUs
            val modelErrorUs = if (hasModel && path == Path.BOOTTIME_TIMESTAMP) fromAnchor - model(start) else Double.NaN
            lossConfirmed = trackOverruns(anchorFramePosition, anchorTimeUs, modelErrorUs, readFrame0Us, readReturnUs)
            learnOffset(fromAnchor - fallbackEstimate(start), readReturnUs)
        }

        when {
            valid -> {
                if (path != Path.BOOTTIME_TIMESTAMP) {
                    if (hasModel) {
                        pathChanges++
                        if (logPathChange()) {
                            log(
                                "audio timestamps: BOOTTIME getTimestamp (was $path), anchored minus read-time model " +
                                    "${ms(fromAnchor - fallbackEstimate(start))} ms, model off by ${ms(model(start) - fromAnchor)} ms: slewed, not stepped (#$pathChanges)",
                            )
                        }
                        slewLarge = true
                    } else {
                        log("audio timestamps: BOOTTIME getTimestamp (was $path)")
                    }
                    path = Path.BOOTTIME_TIMESTAMP
                    endHold()
                    if (hasModel) resetBaseline(start, fromAnchor)
                    update(start, fromAnchor, readReturnUs, force = true)
                } else {
                    if (routeRebase) resetBaseline(start, fromAnchor) // no drift estimate across the shift
                    updateFromAnchor(start, fromAnchor, readReturnUs, lossConfirmed)
                    if (routeRebase) {
                        resetBaseline(start, fromAnchor) // also after a step to the loss alone
                        routeRebase = false
                    }
                }
            }
            path == Path.BOOTTIME_TIMESTAMP -> {
                if (readReturnUs - lastValidAnchorUs > ANCHOR_LOST_US) {
                    path = Path.READ_TIME_FALLBACK
                    pathChanges++
                    endHold()
                    val measured = fallbackMeasurement(start)
                    if (logPathChange()) {
                        val offset = if (anchorOffsetUs.isNaN()) "unknown" else "${ms(anchorOffsetUs)} ms (kept)"
                        log(
                            "audio timestamps: no valid getTimestamp for ${ANCHOR_LOST_US / 1000} ms, read-time fallback, " +
                                "anchored minus read-time model $offset, model off by ${ms(model(start) - measured)} ms: slewed, not stepped (#$pathChanges)",
                        )
                    }
                    slewLarge = true
                    resetBaseline(start, measured)
                }
            }
            path == Path.WAITING -> {
                if (readReturnUs - firstReadUs >= waitForAnchorUs) {
                    log("audio timestamps: no getTimestamp after ${waitForAnchorUs / 1000} ms, read-time fallback (late by the input latency)")
                    path = Path.READ_TIME_FALLBACK
                    update(start, fallbackMeasurement(start), readReturnUs, force = true)
                }
            }
            else -> update(start, fallbackMeasurement(start), readReturnUs, force = false)
        }
    }

    /**
     * The microphone route changed (a headset or microphone plugged in or out) at about [nowUs]
     * (BOOTTIME, as the read return times): the input latency, and with it the anchors' offset to
     * the read times, may change. The output stays sample-continuous: for [ROUTE_SETTLE_US] an
     * anchor jump counts as lost samples only as far as the read times jumped too (the rest is
     * slewed to), the read-time fallback steps nothing, and [anchorOffsetUs] is learned anew.
     * Call it on the capture thread, before the next [onRead].
     */
    fun onRouteChanged(nowUs: Long) {
        routeChanges++
        routeChangeUs = nowUs
        // The fallback window still holds read times from the old route.
        offsetSamples = 0
        offsetPausedUntilUs = nowUs + FALLBACK_WINDOW_US
        if (routeChanges <= 20 || routeChanges % 100 == 0L) {
            val offset = if (anchorOffsetUs.isNaN()) "unknown" else "${ms(anchorOffsetUs)} ms"
            log("audio timestamps: route change on $path, anchored minus read-time model was $offset, re-learning (#$routeChanges)")
        }
    }

    internal fun inRouteSettle(nowUs: Long) = routeChangeUs != Long.MIN_VALUE && nowUs - routeChangeUs in 0..ROUTE_SETTLE_US

    private fun logPathChange() = pathChanges <= 20 || pathChanges % 100 == 0L

    internal fun ms(us: Double) = (us / 100).roundToLong() / 10.0

    /**
     * The mic delay of the route from now on, [delayUs] ≥ 0 (see the class comment): applied from
     * the next frame to read ([framesRead]), as a step of the output. Call it on the capture
     * thread, after [onRouteChanged] and before the next [onRead]. Setting it again before that
     * frame was stamped replaces the value and keeps the frame.
     */
    fun setMicDelay(delayUs: Long) {
        require(delayUs >= 0)
        if (pendingDelayFrame < 0) {
            if (delayUs == micDelayUs) return
            pendingDelayFrame = framesRead
        }
        pendingDelayUs = delayUs
    }

    private fun applyMicDelay() {
        val old = micDelayUs
        val new = pendingDelayUs
        pendingDelayFrame = -1
        if (new == old) return
        micDelayUs = new
        if (lastOutUs == Long.MIN_VALUE) {
            log("audio timestamps: mic delay ${new / 1000} ms from frame $framesStamped (before the first stamp)")
            return
        }
        micDelaySteps++
        if (new > old) {
            dropBeforeUs = lastOutEndUs
            log("audio timestamps: mic delay ${new / 1000} ms (was ${old / 1000}) from frame $framesStamped: dropping buffers up to the last stamp, not stepped back")
        } else {
            dropBeforeUs = Long.MIN_VALUE
            log("audio timestamps: mic delay ${new / 1000} ms (was ${old / 1000}) from frame $framesStamped: stepped forward ${(old - new) / 1000} ms")
        }
    }

    /**
     * The capture timestamp of the next [count] frames to stamp (in read order), strictly
     * increasing; or [DROPPED] right after a mic delay increase (the caller drops the buffer, its
     * frames count as stamped). Only valid when [ready].
     */
    fun next(count: Int): Long {
        check(hasModel) { "no timestamp model yet" }
        if (pendingDelayFrame >= 0 && framesStamped >= pendingDelayFrame) applyMicDelay()
        var out = (model(framesStamped) - micDelayUs).roundToLong()
        if (dropBeforeUs != Long.MIN_VALUE) {
            if (out < dropBeforeUs) {
                framesStamped += count
                micDelayDroppedFrames += count
                return DROPPED
            }
            dropBeforeUs = Long.MIN_VALUE
        }
        if (lastOutUs != Long.MIN_VALUE && out <= lastOutUs) {
            out = lastOutUs + 1
            clamped++
        }
        lastOutUs = out
        lastOutEndUs = out + (count * usPerFrame).roundToLong()
        framesStamped += count
        return out
    }

    /**
     * Passes over the next [count] frames in read order without stamping them: the caller dropped
     * that buffer. Works with or without a model.
     */
    fun skip(count: Int) {
        require(count > 0)
        check(framesStamped + count <= framesRead) { "skipping frames that were not read" }
        framesStamped += count
    }

    internal fun model(n: Long) = refTs + (n - refFrame) * slope

    companion object {
        /** [next]'s answer for a buffer to drop after a mic delay increase. */
        const val DROPPED = Long.MIN_VALUE

        /** Model update interval. */
        const val REANCHOR_US = 1_000_000L

        /**
         * A later measurement than this means a gap: step forward (on the BOOTTIME path once the
         * overrun detector confirms it).
         */
        const val STEP_US = 10_000.0

        /** Phase errors are corrected over about this long... */
        const val PHASE_HORIZON_US = 2_000_000.0

        /** ...at most this fast (0.5 %: 5 ms per second). */
        const val MAX_SLEW_PPM = 5_000.0

        /** Drift is estimated once the baseline spans this much audio. */
        const val MIN_DRIFT_SPAN_US = 2_000_000.0

        /** A crystal is off by tens of ppm; more than this is a measurement problem. */
        const val MAX_DRIFT_PPM = 2_000.0

        /** An anchor may put the newest sample this far after the read returned (clock read noise). */
        const val ANCHOR_SLACK_US = 2_000.0

        const val FALLBACK_WINDOW_US = 2_000_000L

        /** Read-time fallback entries kept at most (2 s of 1024-frame reads is under 100). */
        const val FALLBACK_CAPACITY = 512

        /** A forward jump of the anchors' frame-0 time larger than this is an overrun... */
        const val OVERRUN_US = 3_000.0

        /** ...once it has held for this long (real losses are permanent, glitches are not)... */
        const val OVERRUN_HOLD_US = 1_000_000L

        /** ...over at least this many accepted anchors. */
        const val OVERRUN_CONFIRM = 3

        /**
         * A held BOOTTIME step ([STEP_US]) goes ahead without a confirmed overrun after this long:
         * the detector confirms a real loss after [OVERRUN_HOLD_US]; plus one update interval of
         * margin.
         */
        const val MAX_STEP_HOLD_US = OVERRUN_HOLD_US + REANCHOR_US

        /** Small anchor differences pull the frame-0 reference this fraction of the way. */
        const val OVERRUN_TRACK_GAIN = 0.02

        /** Without a valid anchor for this long the BOOTTIME path is given up. */
        const val ANCHOR_LOST_US = 5_000_000L

        /**
         * After a route change, this long: anchor jumps are checked against the read times, and the
         * read-time fallback steps nothing. It covers losing the anchors at the change
         * ([ANCHOR_LOST_US]) and the fallback's first updates.
         */
        const val ROUTE_SETTLE_US = 10_000_000L

        /** Anchored minus read-time samples are averaged with at least this weight (~1 s of reads). */
        const val OFFSET_GAIN = 0.02
    }
}
