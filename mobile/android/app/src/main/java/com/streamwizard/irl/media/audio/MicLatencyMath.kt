package com.streamwizard.irl.media.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Pure onset detection and gap math for the mic latency probe (SWIRL-197, [MicLatencyProbe]).
 *
 * Both onsets are the first threshold crossing after a quiet noise window, with the threshold a
 * multiple of that window's noise, interpolated between samples. A window that is already above
 * the threshold, a missing crossing or a crossing that does not hold (a click) gives NaN: the
 * trial is rejected.
 */
object MicLatencyMath {
    /** High-pass corner for the mic signal: keeps the motor buzz, drops handling rumble and DC. */
    const val AUDIO_HIGH_PASS_HZ = 100.0

    /**
     * Fractional frame where a buzz starts in mono [pcm], searched in [from, to) with the noise
     * floor from [noiseFrom, from). NaN when missing or ambiguous.
     */
    fun audioOnsetFrame(pcm: ShortArray, sampleRate: Int, noiseFrom: Int, from: Int, to: Int, k: Double = 8.0, minLevel: Double = 30.0): Double {
        val n0 = max(noiseFrom, 0)
        val end = minOf(to, pcm.size)
        val settle = sampleRate / 100 // 10 ms: the high-pass time constant is 1.6 ms
        if (from - n0 < settle + sampleRate / 50 || end <= from) return Double.NaN
        // One-pole high-pass, run from the start of the noise window.
        val rc = 1.0 / (2 * PI * AUDIO_HIGH_PASS_HZ)
        val a = rc / (rc + 1.0 / sampleRate)
        val y = DoubleArray(end - n0)
        for (i in 1 until y.size) y[i] = a * (y[i - 1] + pcm[n0 + i] - pcm[n0 + i - 1])
        var sum = 0.0
        var peak = 0.0
        for (i in settle until from - n0) {
            sum += y[i] * y[i]
            peak = max(peak, abs(y[i]))
        }
        val thr = max(k * sqrt(sum / (from - n0 - settle)), minLevel)
        if (peak >= thr) return Double.NaN
        val hit = (from - n0 until y.size).firstOrNull { abs(y[it]) >= thr } ?: return Double.NaN
        // A buzz stays loud: over the next 20 ms at least a fifth of the samples above half the threshold.
        val holdEnd = minOf(y.size, hit + sampleRate / 50)
        val loud = (hit until holdEnd).count { abs(y[it]) >= thr / 2 }
        if (holdEnd - hit < sampleRate / 50 || loud < (holdEnd - hit) / 5) return Double.NaN
        return n0 + interpolate(hit, abs(y[hit - 1]), abs(y[hit]), thr)
    }

    /**
     * BOOTTIME µs where a shake starts in accelerometer events ([tUs] ascending, [xyz] interleaved
     * x, y, z), searched in [fromUs, toUs) with baseline and noise from [noiseFromUs, fromUs).
     * NaN when missing or ambiguous.
     */
    fun accelOnsetUs(tUs: LongArray, xyz: FloatArray, count: Int, noiseFromUs: Long, fromUs: Long, toUs: Long, k: Double = 6.0, minLevel: Double = 0.05): Double {
        val noise = (0 until count).filter { tUs[it] in noiseFromUs until fromUs }
        if (noise.size < 10) return Double.NaN
        val bx = noise.sumOf { xyz[3 * it].toDouble() } / noise.size
        val by = noise.sumOf { xyz[3 * it + 1].toDouble() } / noise.size
        val bz = noise.sumOf { xyz[3 * it + 2].toDouble() } / noise.size
        fun dev(i: Int): Double {
            val dx = xyz[3 * i] - bx
            val dy = xyz[3 * i + 1] - by
            val dz = xyz[3 * i + 2] - bz
            return sqrt(dx * dx + dy * dy + dz * dz)
        }
        val thr = max(k * sqrt(noise.sumOf { dev(it) * dev(it) } / noise.size), minLevel)
        if (noise.any { dev(it) >= thr }) return Double.NaN
        val hit = (noise.last() + 1 until count).firstOrNull { tUs[it] >= toUs || dev(it) >= thr } ?: return Double.NaN
        if (tUs[hit] >= toUs) return Double.NaN
        // A shake stays: at least 2 of the next 5 samples above half the threshold.
        val holdEnd = minOf(count, hit + 5)
        if (holdEnd - hit < 5 || (hit until holdEnd).count { dev(it) >= thr / 2 } < 2) return Double.NaN
        val f = interpolate(hit, dev(hit - 1), dev(hit), thr) - (hit - 1)
        return tUs[hit - 1] + f * (tUs[hit] - tUs[hit - 1])
    }

    /** Index (fractional, between [i] − 1 and [i]) where the line from [before] to [at] reaches [thr]. */
    private fun interpolate(i: Int, before: Double, at: Double, thr: Double): Double =
        if (at <= before) i.toDouble() else i - 1 + ((thr - before) / (at - before)).coerceIn(0.0, 1.0)

    /**
     * Stamped time (µs) of fractional [frame], given buffers starting at frames [starts] stamped
     * [stamps] (the first [n] of them, ascending). NaN before the first stamped buffer.
     */
    fun frameTimeUs(frame: Double, starts: LongArray, stamps: LongArray, n: Int, sampleRate: Int): Double {
        if (n == 0 || frame.isNaN() || frame < starts[0]) return Double.NaN
        var lo = 0
        var hi = n - 1
        while (lo < hi) {
            val mid = (lo + hi + 1) / 2
            if (starts[mid] <= frame) lo = mid else hi = mid - 1
        }
        return stamps[lo] + (frame - starts[lo]) * 1_000_000.0 / sampleRate
    }

    data class Summary(val n: Int, val medianMs: Double, val minMs: Double, val maxMs: Double)

    /** Median, min and max of the finite [gapsMs]; null when there are none. */
    fun summarize(gapsMs: List<Double>): Summary? {
        val s = gapsMs.filter { it.isFinite() }.sorted()
        if (s.isEmpty()) return null
        val median = if (s.size % 2 == 1) s[s.size / 2] else (s[s.size / 2 - 1] + s[s.size / 2]) / 2
        return Summary(s.size, median, s.first(), s.last())
    }
}
