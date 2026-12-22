package com.streamwizard.irl.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** SWIRL-118: the encoder gets min(sender value, streamer maximum), and the maximum moves live. */
class EncoderBitrateTest {

    @Test
    fun `ingest targets are capped at the maximum and at least the floor`() {
        val b = EncoderBitrate(minKbps = 500, startKbps = 2_500, maxKbps = 4_000)
        assertEquals(2_500, b.appliedKbps)
        assertEquals(3_000, b.onSenderTarget(3_000))
        assertEquals(4_000, b.onSenderTarget(6_000))
        assertNull("already there", b.onSenderTarget(7_000))
        assertEquals(3_500, b.onSenderTarget(3_500))
        assertEquals(500, b.onSenderTarget(300))
        assertNull(b.onSenderTarget(0))
        assertNull(b.onSenderTarget(-5))
        assertEquals(500, b.appliedKbps)
    }

    @Test
    fun `the start is clamped into floor and maximum`() {
        assertEquals(2_000, EncoderBitrate(500, 2_500, 2_000).appliedKbps)
        assertEquals(500, EncoderBitrate(500, 100, 2_000).appliedKbps)
        assertThrows(IllegalArgumentException::class.java) { EncoderBitrate(500, 2_500, 400) }
        assertThrows(IllegalArgumentException::class.java) { EncoderBitrate(0, 2_500, 4_000) }
    }

    @Test
    fun `lowering the maximum while live cuts at once, raising it restores the ingest target`() {
        val b = EncoderBitrate(500, 2_500, 6_000)
        assertEquals(5_500, b.onSenderTarget(5_500)) // the ingest wants 5.5 Mbit/s
        assertEquals(3_000, b.setMax(3_000))
        assertEquals(3_000, b.maxKbps)
        assertNull("the ingest's unchanged value stays capped", b.onSenderTarget(5_500))
        assertEquals("back up to the ingest's target", 5_500, b.setMax(8_000))
        assertNull("a higher maximum than the target changes nothing", b.setMax(8_000))
        assertNull(b.setMax(6_000))
        assertEquals(2_000, b.setMax(2_000))
        assertThrows(IllegalArgumentException::class.java) { b.setMax(100) }
    }

    @Test
    fun `a lower maximum below a low target changes nothing, a higher one never lowers`() {
        val b = EncoderBitrate(500, 2_500, 6_000)
        assertEquals(1_500, b.onSenderTarget(1_500))
        assertNull(b.setMax(4_000))
        assertNull(b.setMax(8_000))
        assertEquals(1_500, b.appliedKbps)
    }

    @Test
    fun `a fallback step from above the maximum still cuts, by its ratio`() {
        // The ingest's target is 6000 but the streamer caps at 2000; the return path dies and the
        // sender steps 6000 -> 3000 -> 2100 (it thinks the encoder has 6000).
        val b = EncoderBitrate(500, 2_500, 2_000)
        assertEquals("the start is capped already", 2_000, b.appliedKbps)
        assertNull(b.onSenderTarget(6_000))
        assertEquals("0.5x of what the encoder has", 1_000, b.onSenderTarget(3_000))
        assertEquals("then 0.7x", 700, b.onSenderTarget(2_100))
        assertEquals("never below the floor (700 x 0.7 = 490)", 500, b.onSenderTarget(1_470))
        assertNull(b.onSenderTarget(1_029))
        // The ingest answers again with its unchanged 6000: the cap applies once more.
        assertEquals(2_000, b.onSenderTarget(6_000))
    }

    @Test
    fun `a fallback step below the maximum is applied as is`() {
        val b = EncoderBitrate(500, 2_500, 4_000)
        assertEquals(4_000, b.onSenderTarget(6_000))
        assertEquals("0.5 x 6000 is below the cap", 3_000, b.onSenderTarget(3_000))
        assertEquals(2_100, b.onSenderTarget(2_100))
    }

    @Test
    fun `an ingest cut below the maximum is absolute, not scaled`() {
        val b = EncoderBitrate(500, 2_500, 4_000)
        assertEquals(4_000, b.onSenderTarget(6_000))
        // Congestion: the ingest cuts to 0.85 x the receive rate (about the 4000 sent).
        assertEquals(3_400, b.onSenderTarget(3_400))
    }
}
