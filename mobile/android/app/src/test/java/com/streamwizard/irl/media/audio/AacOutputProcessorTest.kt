package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.encoder.BufferFlags
import java.nio.ByteBuffer
import kotlin.math.abs
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AacOutputProcessorTest {

    private val asc48Stereo = byteArrayOf(0x11, 0x90.toByte())
    private val fallback = AudioSpecificConfig.aacLc(48_000, 2)!!

    private fun processor(delay: Int = 2048) = AacOutputProcessor(48_000, delay, fallback)

    private fun au(size: Int = 300) = ByteBuffer.wrap(ByteArray(size) { (it % 7).toByte() })

    /** Feeds [n] PCM buffers of 1024 frames starting at capture time [t0] (exact 48 kHz). */
    private fun AacOutputProcessor.feed(n: Int, t0: Long, from: Int = 0) {
        for (i in from until from + n) onInput(i * 1024L, t0 + i * 1024L * 1_000_000 / 48_000)
    }

    @Test
    fun `codec config becomes AUDIO_CONFIG before the first access unit`() {
        val p = processor()
        p.feed(4, 1_000_000)
        assertTrue(p.process(ByteBuffer.wrap(asc48Stereo), BufferFlags.CODEC_CONFIG, 0).isEmpty())
        val out = p.process(au(), 0, 1_000_000)
        assertEquals(listOf(FrameType.AUDIO_CONFIG, FrameType.AUDIO), out.map { it.type })
        assertArrayEquals(asc48Stereo, out[0].toByteArray())
        assertEquals(out[1].captureTsUs, out[0].captureTsUs)
        assertTrue(out.all { it.codec == AudioCodec.AAC_LC })
        assertTrue(p.configFromEncoder)
        // Only once.
        assertEquals(listOf(FrameType.AUDIO), p.process(au(), 0, 1_021_333).map { it.type })
    }

    @Test
    fun `access units present the samples the encoder delay earlier`() {
        val p = processor(delay = 2048)
        val t0 = 10_000_000L
        p.feed(20, t0)
        p.onConfig(asc48Stereo)
        val ts = (0 until 10).map { k -> p.process(au(), 0, t0 + k * 1024L * 1_000_000 / 48_000).last().captureTsUs }
        // AU k presents input frame 1024k - 2048: AU 2 starts with the first captured sample.
        assertEquals(t0 - 42_667, ts[0])
        assertEquals(t0 - 21_333, ts[1])
        assertEquals(t0, ts[2])
        assertEquals(t0 + 7 * 21_333 + 2, ts[9], 1.0)
        // Encoder pts passed through: pts − capture ts = the delay, 42.7 ms, constant.
        assertEquals(42_667L, p.encoderPtsMinusCaptureUs)
        assertTrue(p.encoderPtsSpreadUs <= 2)
    }

    private fun assertEquals(expected: Long, actual: Long, delta: Double) =
        org.junit.Assert.assertEquals(expected.toDouble(), actual.toDouble(), delta)

    @Test
    fun `a delay that is not a whole frame is interpolated within the input buffer`() {
        val p = processor(delay = 2112)
        p.feed(10, 0)
        val ts = (0 until 4).map { p.process(au(), 0, 0).last().captureTsUs }
        // AU 3 presents frame 3072 - 2112 = 960: 20 ms after the first sample.
        assertEquals(20_000L, ts[3])
    }

    @Test
    fun `capture timestamps follow the fed timestamps, not the encoder pts`() {
        // The timestamper slewed: input buffers are 21.4 ms apart instead of 21.333.
        val p = processor(delay = 1024)
        for (i in 0 until 10) p.onInput(i * 1024L, 1_000_000L + i * 21_400L)
        val ts = (0 until 8).map { k -> p.process(au(), 0, 1_000_000L + k * 21_333L).last().captureTsUs }
        assertEquals(1_000_000L + 6 * 21_400L, ts[7])
    }

    /**
     * Input buffers as the encoder thread records them when [skipped] PCM buffers were dropped
     * before the encoder: the input index continues, the capture time jumps by the dropped time.
     */
    private fun AacOutputProcessor.feedWithDrop(n: Int, t0: Long, dropAfter: Int, skipped: Int) {
        for (i in 0 until n) {
            val readIndex = if (i < dropAfter) i else i + skipped
            onInput(i * 1024L, t0 + readIndex * 1024L * 1_000_000 / 48_000)
        }
    }

    @Test
    fun `an input buffer dropped before the encoder leaves a hole of its duration`() {
        val p = processor(delay = 2048)
        val t0 = 10_000_000L
        p.feedWithDrop(20, t0, dropAfter = 5, skipped = 1)
        val ts = (0 until 15).map { p.process(au(), 0, 0).last().captureTsUs }
        val dts = ts.zipWithNext { a, b -> b - a }
        // AU k presents input frame 1024k - 2048: AU 6 holds input buffer 4 (read 4), AU 7 input
        // buffer 5 (read 6, after the dropped read 5).
        assertEquals(t0 + 4 * 21_333L, ts[6], 2.0)
        assertEquals(t0 + 6 * 21_333L, ts[7], 2.0)
        dts.forEachIndexed { i, d ->
            val expected = if (i == 6) 42_667.0 else 21_333.0
            assertEquals("dt $i", expected, d.toDouble(), 1.0)
        }
        assertEquals(0, p.nonIncreasingTimestamps)
    }

    @Test
    fun `a dropped input buffer inside an access unit with a fractional delay`() {
        // Delay 2112 is not a whole frame: access units straddle input buffers.
        val p = processor(delay = 2112)
        val t0 = 0L
        p.feedWithDrop(20, t0, dropAfter = 5, skipped = 3)
        val ts = (0 until 15).map { p.process(au(), 0, 0).last().captureTsUs }
        // AU k starts at input frame 1024k - 2112 = 1024(k-3) + 960: input buffer k-3, 20 ms in.
        for (k in 3 until 15) {
            val buffer = k - 3
            val read = if (buffer < 5) buffer else buffer + 3
            assertEquals("AU $k", read * 21_333.33 + 20_000, ts[k].toDouble(), 2.0)
        }
        val dts = ts.zipWithNext { a, b -> b - a }
        assertEquals(4 * 21_333.0, dts[7].toDouble(), 2.0) // AU 7 → 8: the 3 dropped buffers
        assertTrue(dts.filterIndexed { i, _ -> i != 7 }.all { abs(it - 21_333) <= 1 })
        assertEquals(0, p.nonIncreasingTimestamps)
    }

    @Test
    fun `no config from the encoder falls back to one built from the settings`() {
        val p = processor()
        p.feed(4, 0)
        val out = p.process(au(), 0, 0)
        assertEquals(FrameType.AUDIO_CONFIG, out[0].type)
        assertArrayEquals(asc48Stereo, out[0].toByteArray())
        assertEquals(false, p.configFromEncoder)
    }

    @Test
    fun `invalid configs are ignored and a changed config is sent again`() {
        val p = processor()
        p.feed(10, 0)
        p.onConfig(byteArrayOf(0x11)) // too short
        assertEquals(1, p.invalidConfigs)
        p.onConfig(asc48Stereo)
        p.process(au(), 0, 0)
        p.onConfig(asc48Stereo) // same: nothing new
        assertEquals(listOf(FrameType.AUDIO), p.process(au(), 0, 0).map { it.type })
        val mono = byteArrayOf(0x11, 0x88.toByte())
        p.onConfig(mono)
        val out = p.process(au(), 0, 0)
        assertEquals(listOf(FrameType.AUDIO_CONFIG, FrameType.AUDIO), out.map { it.type })
        assertArrayEquals(mono, out[0].toByteArray())
        assertEquals(1, p.config.channelConfig)
    }

    @Test
    fun `an ADTS header from the encoder is stripped`() {
        val p = processor()
        p.feed(4, 0)
        val payload = ByteArray(200) { it.toByte() }
        val adts = AudioSpecificConfig.parse(asc48Stereo)!!.adtsHeader(payload.size)!! + payload
        val out = p.process(ByteBuffer.wrap(adts), 0, 0)
        assertArrayEquals(payload, out.last().toByteArray())
        assertEquals(1, p.adtsStripped)
    }

    @Test
    fun `timestamps never go backwards even if the input record does`() {
        val p = processor(delay = 0)
        p.onInput(0, 1_000_000)
        p.onInput(1024, 900_000) // a broken record
        val a = p.process(au(), 0, 0).last().captureTsUs
        val b = p.process(au(), 0, 0).last().captureTsUs
        assertTrue(b > a)
        assertEquals(1, p.nonIncreasingTimestamps)
    }
}
