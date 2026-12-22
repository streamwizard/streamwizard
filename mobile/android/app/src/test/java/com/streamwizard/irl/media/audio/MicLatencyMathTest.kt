package com.streamwizard.irl.media.audio

import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-197: onset detection and gap math of the mic latency probe. */
class MicLatencyMathTest {
    private val rate = 48_000

    /** 1 s of noise (σ 20) with a 170 Hz buzz ramping up over 5 ms from [onset] (fractional frame). */
    private fun buzz(onset: Double?, seed: Long = 1): ShortArray {
        val rnd = Random(seed)
        return ShortArray(rate) { i ->
            var v = rnd.nextGaussian() * 20
            if (onset != null && i >= onset) {
                val t = (i - onset) / rate
                v += minOf(1.0, t / 0.005) * 3000 * sin(2 * PI * 170 * t)
            }
            v.toInt().toShort()
        }
    }

    @Test
    fun `audio onset in noise is found within 1 ms`() {
        for ((seed, onset) in listOf(1L to 20_000.0, 2L to 20_123.4, 3L to 31_000.7)) {
            val found = MicLatencyMath.audioOnsetFrame(buzz(onset, seed), rate, 9_600, 19_200, 43_200)
            val errMs = (found - onset) * 1000 / rate
            assertTrue("seed $seed error $errMs ms", errMs >= 0 && errMs < 1.0)
        }
    }

    @Test
    fun `no buzz, a noisy window or a single click is rejected`() {
        assertTrue(MicLatencyMath.audioOnsetFrame(buzz(null), rate, 9_600, 19_200, 43_200).isNaN())
        // The buzz already runs in the noise window.
        assertTrue(MicLatencyMath.audioOnsetFrame(buzz(15_000.0), rate, 9_600, 19_200, 43_200).isNaN())
        // One click, no sustained buzz.
        val click = buzz(null).also { it[25_000] = 5_000 }
        assertTrue(MicLatencyMath.audioOnsetFrame(click, rate, 9_600, 19_200, 43_200).isNaN())
        // Too little noise window.
        assertTrue(MicLatencyMath.audioOnsetFrame(buzz(20_000.0), rate, 19_000, 19_200, 43_200).isNaN())
    }

    /** 400 Hz accelerometer, σ 0.01 per axis, gravity on z; from [onsetUs] x ramps at 200 m/s³ (a motor spinning up). */
    private fun accel(onsetUs: Double?, seed: Long = 7): Triple<LongArray, FloatArray, Int> {
        val rnd = Random(seed)
        val n = 400
        val t = LongArray(n) { 1_000_000L + it * 2_500L + rnd.nextInt(200) } // jittered event times
        val xyz = FloatArray(3 * n)
        for (i in 0 until n) {
            val shake = if (onsetUs != null && t[i] > onsetUs) (t[i] - onsetUs) * 2e-4 else 0.0
            xyz[3 * i] = (rnd.nextGaussian() * 0.01 + minOf(shake, 3.0)).toFloat()
            xyz[3 * i + 1] = (rnd.nextGaussian() * 0.01).toFloat()
            xyz[3 * i + 2] = (9.81 + rnd.nextGaussian() * 0.01).toFloat()
        }
        return Triple(t, xyz, n)
    }

    @Test
    fun `accel onset at 400 Hz is interpolated within 1 ms`() {
        for (onset in (0 until 25).map { 1_400_000.0 + it * 100 }) {
            val (t, xyz, n) = accel(onset)
            val found = MicLatencyMath.accelOnsetUs(t, xyz, n, 1_200_000, 1_390_000, 1_890_000)
            assertTrue("onset $onset found $found", abs(found - onset) < 1_000)
        }
    }

    @Test
    fun `no shake or a shaking noise window is rejected`() {
        val (t, xyz, n) = accel(null)
        assertTrue(MicLatencyMath.accelOnsetUs(t, xyz, n, 1_200_000, 1_390_000, 1_890_000).isNaN())
        val (t2, xyz2, n2) = accel(1_300_000.0)
        assertTrue(MicLatencyMath.accelOnsetUs(t2, xyz2, n2, 1_200_000, 1_390_000, 1_890_000).isNaN())
        // Too few samples in the noise window.
        assertTrue(MicLatencyMath.accelOnsetUs(t, xyz, n, 1_380_000, 1_390_000, 1_890_000).isNaN())
    }

    @Test
    fun `frame time follows the buffer stamps`() {
        val starts = longArrayOf(0, 480, 960)
        val stamps = longArrayOf(1_000_000, 1_010_500, 1_020_000)
        assertEquals(1_000_000.0, MicLatencyMath.frameTimeUs(0.0, starts, stamps, 3, rate), 1e-6)
        assertEquals(1_010_500.0 + 5_000, MicLatencyMath.frameTimeUs(720.0, starts, stamps, 3, rate), 1e-6)
        assertEquals(1_020_000.0 + 20_000, MicLatencyMath.frameTimeUs(1_920.0, starts, stamps, 3, rate), 1e-6)
        // Only two buffers stamped: later frames extrapolate from the second.
        assertEquals(1_010_500.0 + 15_000, MicLatencyMath.frameTimeUs(1_200.0, starts, stamps, 2, rate), 1e-6)
        assertTrue(MicLatencyMath.frameTimeUs(10.0, starts, stamps, 0, rate).isNaN())
        assertTrue(MicLatencyMath.frameTimeUs(Double.NaN, starts, stamps, 3, rate).isNaN())
    }

    @Test
    fun `gap math end to end and the summary`() {
        // Audio stamps 12 ms late: the buzz at frame 20 000 is stamped 12 ms after the shake.
        val shakeUs = 1_400_000.0
        val starts = LongArray(100) { it * 480L }
        val stamps = LongArray(100) { (shakeUs - 20_000 * 1e6 / rate + 12_000 + it * 10_000).toLong() }
        val onset = MicLatencyMath.audioOnsetFrame(buzz(20_000.0), rate, 9_600, 19_200, 43_200)
        val gapMs = (MicLatencyMath.frameTimeUs(onset, starts, stamps, 100, rate) - shakeUs) / 1000
        assertTrue("gap $gapMs", gapMs >= 12.0 && gapMs < 13.0)

        val s = MicLatencyMath.summarize(listOf(3.0, Double.NaN, 1.0, 10.0, 2.0))!!
        assertEquals(MicLatencyMath.Summary(4, 2.5, 1.0, 10.0), s)
        assertEquals(2.0, MicLatencyMath.summarize(listOf(2.0, 1.0, 3.0))!!.medianMs, 0.0)
        assertNull(MicLatencyMath.summarize(listOf(Double.NaN)))
    }
}
