package com.streamwizard.irl.media.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** SWIRL-363: overlay PCM blocks are validated, timed, resampled and mixed into the mic chunks. */
class OverlayStreamMixTest {
    private var now = 1_000_000L
    private val mix = OverlayStreamMix { now }
    private val delayUs = OVERLAY_SYNC_DELAY_MS * 1_000L
    private val micLagUs = 20_000L

    private fun message(rate: Int, channels: Int, samples: ShortArray, stream: Int = 0, version: Int = 1, pad: Int = 0): ByteArray {
        val m = ByteArray(8 + samples.size * 2)
        m[0] = version.toByte()
        m[1] = channels.toByte()
        m[2] = stream.toByte()
        m[3] = pad.toByte()
        for (b in 0..3) m[4 + b] = (rate ushr (8 * b)).toByte()
        samples.forEachIndexed { i, s ->
            m[8 + 2 * i] = s.toByte()
            m[9 + 2 * i] = (s.toInt() shr 8).toByte()
        }
        return m
    }

    private fun flat(frames: Int, channels: Int, value: Int) = ShortArray(frames * channels) { value.toShort() }

    private fun chunk(frames: Int, channels: Int, tsUs: Long, value: Int = 0) = PcmChunk(frames, channels).also {
        it.frames = frames
        it.captureTsUs = tsUs
        for (i in 0 until frames * channels) it.shorts.put(i, value.toShort())
    }

    private fun samples(c: PcmChunk) = List(c.frames * c.channels) { c.shorts.get(it).toInt() }

    /** The encoder runs at [rate] / [channels]: the mix learns the mic format from it. */
    private fun encoderAt(rate: Int, channels: Int) = mix.mixInto(chunk(1, channels, 0), rate)

    /** Where a block pushed now (of [durationUs]) starts playing. */
    private fun startOf(durationUs: Long) = now - durationUs + delayUs

    @Test
    fun `a valid block parses, every bad header or length is rejected`() {
        val ok = message(48_000, 2, flat(10, 2, 1))
        assertNotNull(OverlayPcm.parse(ok))
        assertEquals(3, OverlayPcm.parse(message(48_000, 1, flat(4, 1, 1), stream = 3))?.streamId)
        assertNull("stream id", OverlayPcm.parse(message(48_000, 1, flat(4, 1, 1), stream = 4)))
        assertNull("version", OverlayPcm.parse(message(48_000, 2, flat(10, 2, 1), version = 2)))
        assertNull("padding", OverlayPcm.parse(message(48_000, 2, flat(10, 2, 1), pad = 1)))
        assertNull("channels 0", OverlayPcm.parse(message(48_000, 0, flat(10, 1, 1))))
        assertNull("channels 3", OverlayPcm.parse(message(48_000, 3, flat(10, 3, 1))))
        assertNull("rate low", OverlayPcm.parse(message(7_999, 1, flat(10, 1, 1))))
        assertNull("rate high", OverlayPcm.parse(message(96_001, 1, flat(10, 1, 1))))
        assertNull("rate huge", OverlayPcm.parse(message(-1, 1, flat(10, 1, 1))))
        assertNotNull(OverlayPcm.parse(message(8_000, 1, flat(10, 1, 1))))
        assertNotNull(OverlayPcm.parse(message(96_000, 1, flat(10, 1, 1))))
        assertNull("half a frame", OverlayPcm.parse(ok.copyOf(ok.size - 2)))
        assertNull("odd length", OverlayPcm.parse(ok.copyOf(ok.size - 1)))
        assertNull("no samples", OverlayPcm.parse(ok.copyOf(8)))
        assertNull("short header", OverlayPcm.parse(ok.copyOf(5)))
        assertNotNull(OverlayPcm.parse(message(48_000, 2, flat(4096, 2, 1))))
        assertNull("too many frames", OverlayPcm.parse(message(48_000, 2, flat(4097, 2, 1))))
    }

    @Test
    fun `a block plays the sync delay after its arrival, lined up by capture timestamps`() {
        encoderAt(48_000, 1)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val start = startOf(10_000)
        val before = chunk(480, 1, start - 10_000)
        mix.mixInto(before, 48_000)
        assertTrue(samples(before).all { it == 0 })
        val at = chunk(480, 1, start)
        mix.mixInto(at, 48_000)
        assertTrue(samples(at).all { it == 1000 })
    }

    @Test
    fun `back-to-back blocks play contiguously, a gap is silence`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        now += 10_000
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 2000)))
        val c = chunk(1440, 1, start)
        mix.mixInto(c, 48_000)
        val s = samples(c)
        assertTrue(s.take(480).all { it == 1000 })
        assertTrue(s.subList(480, 960).all { it == 2000 })
        assertTrue("missing is silence", s.drop(960).all { it == 0 })
    }

    @Test
    fun `a block after a long gap anchors again at its own arrival`() {
        encoderAt(48_000, 1)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        now += 500_000
        encoderAt(48_000, 1)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 2000)))
        val c = chunk(480, 1, startOf(10_000))
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 2000 })
    }

    @Test
    fun `after an underrun the next block anchors again instead of playing late`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        mix.mixInto(chunk(960, 1, start), 48_000)
        now += 20_000
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 2000)))
        val c = chunk(480, 1, startOf(10_000))
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 2000 })
    }

    @Test
    fun `samples whose time has passed are dropped`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val after = chunk(480, 1, start + 20_000)
        mix.mixInto(after, 48_000)
        assertTrue(samples(after).all { it == 0 })
        val again = chunk(480, 1, start)
        mix.mixInto(again, 48_000)
        assertTrue("dropped, not played later", samples(again).all { it == 0 })
    }

    private fun resampledLength(inRate: Int, micRate: Int, blocks: Int): Pair<Int, List<Int>> {
        encoderAt(micRate, 1)
        val start = startOf(10_000)
        repeat(blocks) {
            mix.push("f", 1f, message(inRate, 1, flat(inRate / 100, 1, 1000)))
            now += 10_000
        }
        val c = chunk(micRate / 100 * (blocks + 2), 1, start)
        mix.mixInto(c, micRate)
        val s = samples(c)
        return s.count { it != 0 } to s
    }

    @Test
    fun `44,1 kHz is resampled to 48 kHz at the same length and level`() {
        val (n, s) = resampledLength(44_100, 48_000, blocks = 10)
        assertTrue("$n frames", n in 4_798..4_800)
        assertTrue(s.filter { it != 0 }.all { it == 1000 })
    }

    @Test
    fun `48 kHz is resampled to 44,1 kHz at the same length and level`() {
        val (n, s) = resampledLength(48_000, 44_100, blocks = 10)
        assertTrue("$n frames", n in 4_409..4_410)
        assertTrue(s.filter { it != 0 }.all { it == 1000 })
    }

    @Test
    fun `a sine keeps its amplitude through the resampler`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        val sine = ShortArray(441) { (10_000 * kotlin.math.sin(2 * Math.PI * 441 * it / 44_100.0)).toInt().toShort() }
        mix.push("f", 1f, message(44_100, 1, sine))
        val c = chunk(480, 1, start)
        mix.mixInto(c, 48_000)
        val peak = samples(c).maxOf { kotlin.math.abs(it) }
        assertTrue("peak $peak", peak in 9_900..10_000)
    }

    @Test
    fun `mono is copied to both channels, stereo averaged to mono`() {
        encoderAt(48_000, 2)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val stereo = chunk(480, 2, start)
        mix.mixInto(stereo, 48_000)
        assertTrue(samples(stereo).all { it == 1000 })

        encoderAt(48_000, 1)
        val lr = ShortArray(960) { if (it % 2 == 0) 1000 else 3000 }
        mix.push("g", 1f, message(48_000, 2, lr))
        val mono = chunk(480, 1, startOf(10_000))
        mix.mixInto(mono, 48_000)
        assertTrue(samples(mono).all { it == 2000 })
    }

    @Test
    fun `frames and streams of a frame are summed, the mic too`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("a", 1f, message(48_000, 1, flat(480, 1, 1000)))
        mix.push("b", 1f, message(48_000, 1, flat(480, 1, 2000)))
        mix.push("a", 1f, message(48_000, 1, flat(480, 1, 300), stream = 1))
        val c = chunk(480, 1, start, value = 7)
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 3307 })
    }

    @Test
    fun `the sum is clipped to 16 bits`() {
        encoderAt(48_000, 2)
        val start = startOf(10_000)
        val lr = ShortArray(960) { if (it % 2 == 0) 10_000 else -10_000 }
        mix.push("f", 1f, message(48_000, 2, lr))
        val c = chunk(480, 2, start)
        for (i in 0 until 960) c.shorts.put(i, if (i % 2 == 0) 30_000 else -30_000)
        mix.mixInto(c, 48_000)
        val s = samples(c)
        assertTrue(s.filterIndexed { i, _ -> i % 2 == 0 }.all { it == 32_767 })
        assertTrue(s.filterIndexed { i, _ -> i % 2 == 1 }.all { it == -32_768 })
    }

    @Test
    fun `gain scales the block, gain 0 leaves the mic as it is`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("half", 0.5f, message(48_000, 1, flat(480, 1, 1000)))
        mix.push("zero", 0f, message(48_000, 1, flat(480, 1, 1000)))
        val c = chunk(480, 1, start, value = 5)
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 505 })
        mix.remove("half")
        val d = chunk(480, 1, start + 10_000, value = -42)
        mix.mixInto(d, 48_000)
        assertTrue(samples(d).all { it == -42 })
    }

    @Test
    fun `mixed after the mic mute, a muted chunk carries only the overlay`() {
        val mute = MicMute { now }
        mute.set(true)
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val c = chunk(480, 1, start, value = 12_345)
        mute.apply(c)
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 1000 })
    }

    @Test
    fun `a removed frame takes all its streams along`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000), stream = 2))
        mix.remove("f")
        val c = chunk(480, 1, start)
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 0 })
    }

    @Test
    fun `nothing is queued without a running encoder or across a format change`() {
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        encoderAt(48_000, 1)
        val c = chunk(480, 1, startOf(10_000))
        mix.mixInto(c, 48_000)
        assertTrue("before the first mic chunk", samples(c).all { it == 0 })

        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val start = startOf(10_000)
        encoderAt(44_100, 1)
        val d = chunk(441, 1, start)
        mix.mixInto(d, 44_100)
        assertTrue("format change", samples(d).all { it == 0 })

        now += 2_000_000
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        val e = chunk(441, 1, startOf(10_000))
        mix.mixInto(e, 44_100)
        assertTrue("encoder idle", samples(e).all { it == 0 })
    }

    /**
     * [blocks] blocks of [blockFrames] at [inRate], each sent when complete ± up to 15 ms, while a 48 kHz mic
     * mixes 10 ms chunks in real time. True when they play as one run: no underrun, no anchoring again.
     */
    private fun playsLive(inRate: Int, blockFrames: Int, blocks: Int): Boolean {
        val rnd = java.util.Random(363)
        val t0 = now
        val arrivals = LongArray(blocks) { t0 + (it + 1) * blockFrames * 1_000_000L / inRate + rnd.nextInt(20_001) - 10_000 }
        val out = ArrayList<Int>()
        var capture = t0
        var b = 0
        while (now < arrivals.last() + 300_000) {
            now += 1_000
            // shortcut: assumed mic lag; S24 runs (2026-12-04) at 50 ms showed no gaps, so a mic chunk reaches
            // the encoder at least this long after its end. Measure it if a phone shows gaps.
            while (capture + 10_000 + micLagUs <= now) {
                val c = chunk(480, 1, capture)
                mix.mixInto(c, 48_000)
                out += samples(c)
                capture += 10_000
            }
            while (b < blocks && arrivals[b] <= now) {
                mix.push("f", 1f, message(inRate, 1, flat(blockFrames, 1, 1000)))
                b++
            }
        }
        val first = out.indexOfFirst { it != 0 }
        val last = out.indexOfLast { it != 0 }
        val expected = blocks.toLong() * blockFrames * 48_000 / inRate
        return first >= 0 && out.subList(first, last + 1).all { it == 1000 } && abs(last - first + 1 - expected) <= 48_000 / inRate + 2
    }

    @Test
    fun `real-size blocks with 10 ms jitter play without underrun at every context rate`() {
        assertTrue("2048 at 48 kHz", playsLive(48_000, 2048, blocks = 47))
        assertTrue("512 at 22.05 kHz", playsLive(22_050, 512, blocks = 86))
        assertTrue("256 at 8 kHz", playsLive(8_000, 256, blocks = 62))
    }

    @Test
    fun `the old 2048 at 22,05 kHz block is longer than the delay and underruns`() {
        assertFalse(playsLive(22_050, 2048, blocks = 21))
    }

    @Test
    fun `a flood is dropped before it reaches the ring, the queued sound stays`() {
        encoderAt(48_000, 1)
        val start = startOf(10_000)
        mix.push("f", 1f, message(48_000, 1, flat(480, 1, 1000)))
        repeat(100) { mix.push("f", 1f, message(48_000, 1, flat(4096, 1, 2000))) }
        val c = chunk(48_000, 1, start)
        mix.mixInto(c, 48_000)
        val s = samples(c)
        assertTrue("queued block kept", s.take(480).all { it == 1000 })
        val flood = s.drop(480).count { it != 0 }
        // Accepted up to (500 ms - 2 x delay) ahead of real time, after the queued block: within the 500 ms ring.
        assertTrue("$flood frames", flood in 1..(500 * 48 - 480))
    }

    @Test
    fun `a burst after a stall plays whole, back to back`() {
        encoderAt(48_000, 1)
        // A 250 ms stall: 6 blocks of 2048 (43 ms each) arrive at once.
        val start = startOf(2048 * 1_000_000L / 48_000)
        repeat(6) { mix.push("f", 1f, message(48_000, 1, flat(2048, 1, 2000))) }
        val c = chunk(6 * 2048, 1, start)
        mix.mixInto(c, 48_000)
        assertTrue(samples(c).all { it == 2000 })
    }

    @Test
    fun `one block longer than the ring keeps only the ring's worth`() {
        encoderAt(48_000, 1)
        // 8 kHz x 4096 = 512 ms: 24,571 frames at 48 kHz, more than the 500 ms (24,000) ring.
        mix.push("f", 1f, message(8_000, 1, flat(4096, 1, 1000)))
        val c = chunk(48_000, 1, startOf(512_000))
        mix.mixInto(c, 48_000)
        val s = samples(c)
        assertEquals(24_000, s.count { it != 0 })
        assertTrue(s.filter { it != 0 }.all { it == 1000 })
    }
}
