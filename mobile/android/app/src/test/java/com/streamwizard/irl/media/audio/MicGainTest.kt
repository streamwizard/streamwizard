package com.streamwizard.irl.media.audio

import java.nio.ShortBuffer
import kotlin.math.abs
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MicGainTest {
    private fun noise(n: Int, seed: Int = 7): ShortArray {
        var x = seed
        return ShortArray(n) {
            x = x * 1_103_515_245 + 12_345
            (x shr 16).toShort()
        }
    }

    private fun applied(g: MicGain, samples: ShortArray, channels: Int = 2): ShortArray {
        val buf = ShortBuffer.wrap(samples.copyOf())
        g.apply(buf, channels)
        return buf.array()
    }

    @Test
    fun `unity gain leaves the samples bit-exact`() {
        val g = MicGain()
        val pcm = noise(2048)
        assertArrayEquals(pcm, applied(g, pcm))
        g.set(0f)
        assertArrayEquals(pcm, applied(g, pcm))
    }

    @Test
    fun `back at 0 dB the samples are bit-exact again after one ramp chunk`() {
        val g = MicGain()
        g.set(6f)
        applied(g, noise(2048))
        g.set(0f)
        applied(g, noise(2048)) // the ramp down
        val pcm = noise(2048, seed = 3)
        assertArrayEquals(pcm, applied(g, pcm))
    }

    @Test
    fun `a change ramps over the chunk with no jump, also across chunk boundaries`() {
        val g = MicGain()
        val input = 1_000
        val gains = ArrayList<Double>()
        fun chunk() {
            val out = applied(g, ShortArray(1024) { input.toShort() }, channels = 1)
            out.forEach { gains += it.toDouble() / input }
        }
        chunk()
        g.set(20f)
        chunk()
        g.set(-20f) // reversed mid-way: the next ramp starts where this one ended
        chunk()
        g.set(20f)
        chunk()
        chunk()
        val maxStep = gains.zipWithNext { a, b -> abs(b - a) }.max()
        // The full range (0.1 to 10) over 1024 frames, plus rounding to 16 bit.
        assertTrue("max gain step $maxStep", maxStep <= 9.9 / 1024 + 2.0 / input)
        assertEquals(10.0, gains.last(), 1e-3)
        assertEquals(10.0, gains[2 * 1024 - 1], 1e-3) // first ramp lands on the target
        assertEquals(0.1, gains[3 * 1024 - 1], 1e-3)
    }

    @Test
    fun `stereo frames get one gain for both channels`() {
        val g = MicGain()
        g.set(12f)
        val out = applied(g, ShortArray(2048) { 500 })
        for (f in 0 until 1024) assertEquals(out[2 * f], out[2 * f + 1])
    }

    @Test
    fun `samples saturate at the 16-bit range`() {
        val g = MicGain()
        g.set(20f)
        applied(g, ShortArray(2048)) // settle on the target
        val out = applied(g, shortArrayOf(20_000, -20_000, 1_000, -1_000))
        assertArrayEquals(shortArrayOf(Short.MAX_VALUE, Short.MIN_VALUE, 10_000, -10_000), out)
    }

    @Test
    fun `only position to limit is touched`() {
        val g = MicGain()
        g.set(6f)
        val buf = ShortBuffer.wrap(ShortArray(8) { 1_000 })
        buf.position(2)
        buf.limit(6)
        g.apply(buf, 2)
        val a = buf.array()
        assertEquals(1_000, a[1].toInt())
        assertEquals(1_000, a[6].toInt())
        assertEquals(1_995, a[5].toInt()) // the last frame in range is at the target (6 dB ≈ ×1.995)
        assertEquals(2, buf.position())
    }

    @Test
    fun `the gain is clamped to -20 to +20 dB`() {
        val g = MicGain()
        g.set(50f)
        assertEquals(20f, g.gainDb)
        g.set(-50f)
        assertEquals(-20f, g.gainDb)
        g.set(Float.NaN)
        assertEquals(0f, g.gainDb)
        g.set(3.5f)
        assertEquals(3.5f, g.gainDb)
    }
}
