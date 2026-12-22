package com.streamwizard.irl.media.audio

import java.nio.ShortBuffer
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sqrt

/** RMS and peak level of 16-bit PCM in dBFS (full-scale square wave = 0 dBFS RMS). */
data class AudioLevel(val rmsDbfs: Double, val peakDbfs: Double)

/**
 * Accumulates the level of 16-bit PCM between two [take] calls. [add] / [addAll] run on the
 * capture thread, [take] on any thread.
 */
class LevelMeter {
    private var sumSquares = 0.0
    private var samples = 0L
    private var peak = 0
    private var last = AudioLevel(FLOOR_DBFS, FLOOR_DBFS)

    /** Adds the samples from [pcm]'s position to its limit; [pcm] is not modified. Allocates a scratch array. */
    fun add(pcm: ShortBuffer) = addAll(pcm, ShortArray(pcm.remaining()), this, null)

    @Synchronized
    private fun addStats(sum: Double, count: Int, chunkPeak: Int) {
        sumSquares += sum
        samples += count
        if (chunkPeak > peak) peak = chunkPeak
    }

    /** The level since the previous call (the previous value if no samples arrived), then resets. */
    @Synchronized
    fun take(): AudioLevel {
        if (samples == 0L) return last
        val rms = sqrt(sumSquares / samples) / FULL_SCALE
        last = AudioLevel(toDbfs(rms), toDbfs(peak / FULL_SCALE))
        sumSquares = 0.0
        samples = 0
        peak = 0
        return last
    }

    companion object {
        const val FLOOR_DBFS = -90.0
        private const val FULL_SCALE = 32_768.0

        fun toDbfs(linear: Double): Double = if (linear <= 0) FLOOR_DBFS else maxOf(FLOOR_DBFS, 20 * log10(linear))

        /**
         * Measures the samples from [pcm]'s position to its limit once and adds them to [a] and [b]
         * (null ones skipped). One bulk read into [scratch] (at least `pcm.remaining()` long), no
         * allocation; [pcm]'s position is restored.
         */
        fun addAll(pcm: ShortBuffer, scratch: ShortArray, a: LevelMeter?, b: LevelMeter?) {
            val n = pcm.remaining()
            val pos = pcm.position()
            pcm.get(scratch, 0, n)
            pcm.position(pos)
            var sum = 0.0
            var p = 0
            for (i in 0 until n) {
                val s = scratch[i].toInt()
                sum += (s * s).toDouble()
                val m = abs(s)
                if (m > p) p = m
            }
            a?.addStats(sum, n, p)
            b?.addStats(sum, n, p)
        }
    }
}
