package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.EncoderBitrate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The bitrate a new video encoder starts at (SWIRL-107 with SWIRL-118/123): a camera switch to
 * another id recreates the encoder, and it must come back at the current target under the
 * streamer's maximum, not at the start bitrate and not at the floor. Here the pipeline's
 * [VideoBitrateTarget] is fed the way the uplink feeds it: through the sender's [EncoderBitrate].
 */
class VideoBitrateTargetTest {

    private val limits = BitrateLimits()

    /** The uplink's path: native target, clamped, capped by the maximum, then `setBitrate`. */
    private fun EncoderBitrate.target(kbps: Int, into: VideoBitrateTarget) {
        onSenderTarget(limits.clamp(kbps))?.let { into.set(it * 1_000) }
    }

    @Test
    fun `a switch's new encoder starts at the current target, not the start bitrate`() {
        val t = VideoBitrateTarget()
        val b = EncoderBitrate(limits.minKbps, BitrateLimits.START_KBPS, 6_000)
        t.startRun(BitrateLimits.START_KBPS * 1_000)
        b.target(4_800, t)
        b.target(5_600, t)
        assertEquals(5_600_000, t.latestBps)
        // The new encoder is created at latestBps: nothing to catch up with afterwards.
        assertNull(t.missedSince(t.latestBps))
    }

    @Test
    fun `the streamer's maximum holds for the new encoder`() {
        val t = VideoBitrateTarget()
        val b = EncoderBitrate(limits.minKbps, BitrateLimits.startKbps(3_000), 3_000)
        t.startRun(BitrateLimits.startKbps(3_000) * 1_000)
        b.target(8_000, t)
        assertEquals("capped on the phone", 3_000_000, t.latestBps)
        // Lowered while live: the next encoder (a flip) starts at the new maximum.
        b.setMax(2_000)?.let { t.set(it * 1_000) }
        assertEquals(2_000_000, t.latestBps)
        // Raised again: up to what the ingest asked for, still under the new maximum.
        b.setMax(4_000)?.let { t.set(it * 1_000) }
        assertEquals(4_000_000, t.latestBps)
    }

    @Test
    fun `a target that comes while the encoders change is applied to the new one`() {
        val t = VideoBitrateTarget()
        t.startRun(2_500_000)
        t.set(5_000_000)
        val startedAt = t.latestBps // the switch creates the new encoder at 5 Mbit/s
        t.set(3_500_000) // the sender cuts before the new encoder is the pipeline's
        assertEquals(3_500_000, t.missedSince(startedAt))
        t.set(5_000_000) // and back: the new encoder already has it
        assertNull(t.missedSince(startedAt))
    }

    /**
     * Why a watchdog restart on the S24 came back at 500 kbit/s: a restart takes the sender's last
     * target, and that was the floor. The floor is deliberate ([BitrateLimits.MIN_KBPS]); the
     * restart path does not pick it on its own.
     */
    @Test
    fun `the new encoder is at the floor only when the sender's last target was`() {
        val t = VideoBitrateTarget()
        val b = EncoderBitrate(limits.minKbps, BitrateLimits.START_KBPS, 6_000)
        t.startRun(BitrateLimits.START_KBPS * 1_000)
        b.target(6_000, t)
        // While the old encoder was failing, cuts took the target down to the floor.
        listOf(3_000, 2_100, 1_470, 1_029, 720, 504, 352, 246, 172).forEach { b.target(it, t) }
        assertEquals(BitrateLimits.MIN_KBPS * 1_000, t.latestBps)
        // The next target after the restart takes over at once.
        b.target(2_400, t)
        assertEquals(2_400_000, t.latestBps)
    }

    @Test
    fun `non-positive values are ignored and a new run starts over`() {
        val t = VideoBitrateTarget()
        assertEquals(0, t.latestBps)
        assertNull("nothing asked yet", t.missedSince(2_500_000))
        t.startRun(2_500_000)
        assertFalse(t.set(0))
        assertFalse(t.set(-1))
        assertEquals(2_500_000, t.latestBps)
        t.set(4_000_000)
        t.startRun(2_500_000) // the next stream
        assertEquals(2_500_000, t.latestBps)
    }
}
