package com.streamwizard.irl.media.audio

import java.nio.ShortBuffer
import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Test

class LevelMeterTest {

    @Test
    fun `a full-scale sine is -3 dBFS RMS and 0 dBFS peak`() {
        val m = LevelMeter()
        val sine = ShortArray(48_000) { (32_767 * sin(2 * PI * 1_000 * it / 48_000)).toInt().toShort() }
        m.add(ShortBuffer.wrap(sine))
        val l = m.take()
        assertEquals(-3.01, l.rmsDbfs, 0.05)
        assertEquals(0.0, l.peakDbfs, 0.01)
    }

    @Test
    fun `silence is the floor and an empty window keeps the last value`() {
        val m = LevelMeter()
        assertEquals(LevelMeter.FLOOR_DBFS, m.take().peakDbfs, 0.0)
        m.add(ShortBuffer.wrap(ShortArray(100)))
        assertEquals(LevelMeter.FLOOR_DBFS, m.take().rmsDbfs, 0.0)
        m.add(ShortBuffer.wrap(shortArrayOf(16_384, -16_384)))
        val l = m.take()
        assertEquals(-6.02, l.peakDbfs, 0.01)
        assertEquals(l, m.take())
    }

    @Test
    fun `one pass feeds both meters from a direct buffer, from its position, leaving it untouched`() {
        val bytes = java.nio.ByteBuffer.allocateDirect(8).order(java.nio.ByteOrder.nativeOrder())
        val pcm = bytes.asShortBuffer()
        pcm.put(shortArrayOf(32_000, 16_384, -16_384, 0)).position(1)
        val a = LevelMeter()
        val b = LevelMeter()
        val scratch = ShortArray(16)
        LevelMeter.addAll(pcm, scratch, a, b)
        assertEquals(1, pcm.position())
        assertEquals(4, pcm.limit())
        val la = a.take()
        assertEquals(la, b.take())
        assertEquals(-6.02, la.peakDbfs, 0.01) // 32_000 before the position is not counted
        // RMS of (16384, -16384, 0) = 16384 * sqrt(2/3).
        assertEquals(20 * kotlin.math.log10(16_384 * kotlin.math.sqrt(2.0 / 3) / 32_768), la.rmsDbfs, 1e-9)
        // A second chunk keeps the larger peak across calls, like add().
        LevelMeter.addAll(ShortBuffer.wrap(shortArrayOf(100)), scratch, a, null)
        LevelMeter.addAll(ShortBuffer.wrap(shortArrayOf(8_192)), scratch, a, null)
        assertEquals(-12.04, a.take().peakDbfs, 0.01)
    }
}
