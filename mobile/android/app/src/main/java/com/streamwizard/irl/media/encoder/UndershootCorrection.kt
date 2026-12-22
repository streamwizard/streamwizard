package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.FrameType
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Corrects for an encoder that delivers less than the bitrate it is set to (SWIRL-304): the S24's
 * HEVC encoder in CBR gave about 8-10 % below its target at higher rates (SWIRL-16). Only for an
 * encoder in CBR (the caller's choice); codec thread only.
 *
 * The target is the sender's encoder share after the FEC overhead (SWIRL-281), what the encoder
 * should deliver; the codec is set to `target × gain`. The sender divides the wire target by a
 * byte ratio (repair bytes per video byte), which does not depend on how many video bytes the
 * encoder makes, so the two do not fight. The gain is `1 / e`, `e` = the encoder's output over
 * what the codec was set to, measured over whole GOPs (keyframe to keyframe, so a keyframe's size
 * averages out) covering at least [windowUs].
 *
 * Guards against a gain that runs away or blunts a cut:
 * - Gain within 1.0 and [maxGain]. A raise must be at least [RAISE_STEP] (a smaller shortfall is
 *   within the target), and is checked: the next window's output over target must rise by at
 *   least half the raise. If not (VBR-like behaviour, a scene that does not need the bits, an
 *   encoder that ignores the setting), the gain goes back to 1.0 and no raise comes for
 *   [HOLD_WINDOWS] windows. So the gain never climbs while the output does not follow it.
 * - `e` below [minEfficiency]: no undershoot but a scene that does not need the bits; gain 1.0.
 * - Any decrease of the target drops the gain to 1.0 ([codecBpsFor]): a cut answers congestion
 *   and a gain must not blunt it.
 * - The window only holds GOPs whose targets are within 10 % of each other, so a grow ramp or a
 *   chain of small cuts (where the encoder's lag reads as an undershoot) is not measured.
 * - A frame gap of [MAX_GAP_US] or more (camera stall) restarts the measurement at the next
 *   keyframe; after a gain change the next window measures the new setting alone.
 *
 * Two-phase, so nothing moves unless the codec took the value: [codecBpsFor] then [retargeted]
 * for a new target, [onFrame] then [applied] for a new gain.
 */
class UndershootCorrection(
    startBps: Int,
    private val windowUs: Long = 3_500_000,
    private val maxGain: Double = 1.15,
    private val minEfficiency: Double = 0.8,
) {
    /** One evaluation over the window; [changed]: set the codec to [codecBps], then [applied]. */
    data class Update(
        /** Mean target over the window. */
        val targetBps: Long,
        val codecBps: Int,
        val gain: Double,
        val changed: Boolean,
        /** What the encoder put out and what the codec was set to, mean over [spanUs]. */
        val outputBps: Long,
        val askedBps: Long,
        val spanUs: Long,
        /** Why the gain went back to 1.0 after a raise, when it did. */
        val note: String? = null,
    ) {
        fun line(): String = String.format(
            Locale.US,
            "undershoot: output %d kbit/s over %.1f s = %.1f %% of the %d asked of the codec, %.1f %% of target %d; gain %.3f, codec %d kbit/s",
            outputBps / 1_000, spanUs / 1e6, outputBps * 100.0 / askedBps, askedBps / 1_000,
            outputBps * 100.0 / targetBps, targetBps / 1_000, gain, codecBps / 1_000,
        ) + (note?.let { " ($it)" } ?: "")
    }

    private class Gop(target: Int) {
        var spanUs = 0L
        var bits = 0L
        var askedBits = 0L
        var targetBits = 0L
        var minTarget = target
        var maxTarget = target
    }

    /** A raise waiting for its check: output over target before it, and the gains. */
    private class Check(val ratioBefore: Double, val from: Double, val to: Double)

    var gain = 1.0
        private set

    private var targetBps = startBps

    /** What the codec is set to now. */
    var codecBps = startBps
        private set

    private val closed = ArrayDeque<Gop>()
    private var open: Gop? = null
    private var lastTsUs: Long? = null
    private var check: Check? = null
    private var holdUntilUs = Long.MIN_VALUE

    /** The codec value for a new target [toBps]; a decrease is at gain 1.0. */
    fun codecBpsFor(toBps: Int): Int = if (toBps < targetBps) toBps else (toBps * gain).roundToInt()

    /** The codec took [codecBpsFor] of [toBps]. */
    fun retargeted(toBps: Int) {
        if (toBps < targetBps) {
            gain = 1.0
            check = null
        }
        targetBps = toBps
        codecBps = (toBps * gain).roundToInt()
    }

    /** The codec took [u]'s value. */
    fun applied(u: Update) {
        if (u.gain > gain) check = Check(u.outputBps.toDouble() / u.targetBps, gain, u.gain)
        gain = u.gain
        codecBps = (targetBps * gain).roundToInt()
        closed.clear() // the next window measures the new setting alone
    }

    /**
     * One output frame, counted with the capture interval before it; an [Update] each time a GOP
     * closes over a full window, else null.
     */
    fun onFrame(type: FrameType, captureTsUs: Long, sizeBytes: Int): Update? {
        if (type != FrameType.KEY && type != FrameType.DELTA) return null
        val prev = lastTsUs
        lastTsUs = captureTsUs
        val dt = if (prev == null) 0L else captureTsUs - prev
        if (dt <= 0 || dt >= MAX_GAP_US) {
            closed.clear() // no interval to count this frame against
            open = null
            return null
        }
        var update: Update? = null
        val gop = open
        if (type == FrameType.KEY || (gop != null && gop.spanUs >= windowUs)) {
            if (gop != null) update = close(gop, captureTsUs)
            open = Gop(targetBps)
        }
        open?.let {
            it.spanUs += dt
            it.bits += sizeBytes * 8L
            it.askedBits += codecBps.toLong() * dt / 1_000_000
            it.targetBits += targetBps.toLong() * dt / 1_000_000
            it.minTarget = minOf(it.minTarget, targetBps)
            it.maxTarget = maxOf(it.maxTarget, targetBps)
        }
        return update
    }

    private fun close(gop: Gop, nowUs: Long): Update? {
        closed.addLast(gop)
        while (closed.isNotEmpty() && targetMoved()) closed.removeFirst()
        // Keep only the newest GOPs that still cover the window.
        while (closed.size > 1 && closed.sumOf { it.spanUs } - closed.first().spanUs >= windowUs) closed.removeFirst()
        val span = closed.sumOf { it.spanUs }
        val asked = closed.sumOf { it.askedBits }
        val target = closed.sumOf { it.targetBits }
        if (span < windowUs || asked <= 0 || target <= 0) return null
        val bits = closed.sumOf { it.bits }
        val e = bits.toDouble() / asked
        val pending = check
        check = null
        var note: String? = null
        val next = when {
            pending != null && bits.toDouble() / target / pending.ratioBefore - 1 < (pending.to / pending.from - 1) / 2 -> {
                holdUntilUs = nowUs + HOLD_WINDOWS * windowUs
                note = String.format(Locale.US, "output did not follow the raise %.3f -> %.3f, gain 1.0 for a while", pending.from, pending.to)
                1.0
            }
            e < minEfficiency -> 1.0
            else -> {
                val want = (1.0 / e).coerceIn(1.0, maxGain)
                when {
                    want >= gain + RAISE_STEP && nowUs >= holdUntilUs -> want
                    want <= gain - MIN_STEP -> want
                    else -> gain
                }
            }
        }
        return Update(
            targetBps = target * 1_000_000 / span,
            codecBps = (targetBps * next).roundToInt(),
            gain = next,
            changed = next != gain,
            outputBps = bits * 1_000_000 / span,
            askedBps = asked * 1_000_000 / span,
            spanUs = span,
            note = note,
        )
    }

    /** The window's targets are 10 % or more apart. */
    private fun targetMoved(): Boolean {
        val lo = closed.minOf { it.minTarget }.toLong()
        val hi = closed.maxOf { it.maxTarget }.toLong()
        return (hi - lo) * 10 >= lo
    }

    companion object {
        /** A capture gap this long (about three frames at 30 fps) restarts the measurement. */
        const val MAX_GAP_US = 100_000L

        /** Smallest raise of the gain (also what its check can tell from noise). */
        const val RAISE_STEP = 0.03

        /** Smaller cuts of the gain are not applied (no `setParameters` for noise). */
        const val MIN_STEP = 0.01

        /** After a raise the output did not follow: windows without a raise. */
        const val HOLD_WINDOWS = 3
    }
}
