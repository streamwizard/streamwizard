package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.CaptureTimestampMapper
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.NalFixtures.H264_CONFIG
import com.streamwizard.irl.media.NalFixtures.H264_IDR
import com.streamwizard.irl.media.NalFixtures.H264_PPS
import com.streamwizard.irl.media.NalFixtures.H264_SLICE
import com.streamwizard.irl.media.NalFixtures.H264_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_CONFIG
import com.streamwizard.irl.media.NalFixtures.HEVC_IDR
import com.streamwizard.irl.media.NalFixtures.HEVC_PPS
import com.streamwizard.irl.media.NalFixtures.HEVC_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_TRAIL
import com.streamwizard.irl.media.NalFixtures.HEVC_VPS
import com.streamwizard.irl.media.NalFixtures.annexB
import com.streamwizard.irl.media.NalFixtures.bytes
import com.streamwizard.irl.media.NalFixtures.lengthPrefixed
import com.streamwizard.irl.media.PtsClock
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EncoderOutputProcessorTest {

    private val realtime = CaptureTimestampMapper.fixed(PtsClock.BOOTTIME)
    private val hevc = EncoderOutputProcessor(VideoCodec.HEVC, realtime)

    private fun EncoderOutputProcessor.feed(data: ByteArray, flags: Int, ts: Long) = process(ByteBuffer.wrap(data), flags, ts)

    private fun List<EncodedFrame>.types() = map { it.type }

    @Test
    fun `codec config is cached and sent before the first keyframe with its timestamp`() {
        assertEquals(emptyList<EncodedFrame>(), hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0))
        val out = hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 1_000)
        assertEquals(listOf(FrameType.CONFIG, FrameType.KEY), out.types())
        assertArrayEquals(HEVC_CONFIG, out[0].toByteArray())
        assertEquals(1_000, out[0].captureTsUs)
        assertEquals(1_000, out[1].captureTsUs)
        assertArrayEquals(annexB(HEVC_IDR), out[1].toByteArray())
    }

    @Test
    fun `config is repeated before every keyframe but not before delta frames`() {
        hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        val seq = listOf(
            hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 0),
            hevc.feed(annexB(HEVC_TRAIL), 0, 33_333),
            hevc.feed(annexB(HEVC_TRAIL), 0, 66_666),
            hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 100_000),
            hevc.feed(annexB(HEVC_TRAIL), 0, 133_333),
        ).map { it.types() }
        assertEquals(
            listOf(
                listOf(FrameType.CONFIG, FrameType.KEY),
                listOf(FrameType.DELTA),
                listOf(FrameType.DELTA),
                listOf(FrameType.CONFIG, FrameType.KEY),
                listOf(FrameType.DELTA),
            ),
            seq,
        )
    }

    @Test
    fun `a changed config is used from then on and sent before the next frame`() {
        hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 0)
        val newConfig = annexB(HEVC_VPS, HEVC_SPS + bytes(0x99), HEVC_PPS)
        hevc.feed(newConfig, BufferFlags.CODEC_CONFIG, 0)
        val next = hevc.feed(annexB(HEVC_TRAIL), 0, 33_333)
        assertEquals(listOf(FrameType.CONFIG, FrameType.DELTA), next.types())
        assertArrayEquals(newConfig, next[0].toByteArray())
        val key = hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 66_666)
        assertArrayEquals(newConfig, key[0].toByteArray())
    }

    @Test
    fun `an identical config buffer does not trigger an extra config frame`() {
        hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 0)
        hevc.feed(HEVC_CONFIG.copyOf(), BufferFlags.CODEC_CONFIG, 0)
        assertEquals(listOf(FrameType.DELTA), hevc.feed(annexB(HEVC_TRAIL), 0, 1).types())
    }

    @Test
    fun `in-band parameter sets in a keyframe fill the config`() {
        val h264 = EncoderOutputProcessor(VideoCodec.H264, realtime)
        val out = h264.feed(annexB(H264_SPS, H264_PPS, H264_IDR), BufferFlags.KEY_FRAME, 5)
        assertEquals(listOf(FrameType.CONFIG, FrameType.KEY), out.types())
        assertArrayEquals(H264_CONFIG, out[0].toByteArray())
        assertArrayEquals(H264_CONFIG, h264.currentConfig())
    }

    @Test
    fun `a keyframe without any config is still sent and counted`() {
        val out = hevc.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 0)
        assertEquals(listOf(FrameType.KEY), out.types())
        assertEquals(1, hevc.keyframesWithoutConfig)
    }

    @Test
    fun `frame type mapping from flags and nal types`() {
        val h264 = EncoderOutputProcessor(VideoCodec.H264, realtime)
        h264.feed(H264_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        assertEquals(FrameType.KEY, h264.feed(annexB(H264_IDR), BufferFlags.KEY_FRAME, 1).last().type)
        assertEquals(FrameType.DELTA, h264.feed(annexB(H264_SLICE), 0, 2).last().type)
        // An IDR without the key flag is still a random access point.
        assertEquals(FrameType.KEY, h264.feed(annexB(H264_IDR), 0, 3).last().type)
        // END_OF_STREAM with no data emits nothing.
        assertEquals(0, h264.process(ByteBuffer.allocate(0), BufferFlags.END_OF_STREAM, 4).size)
    }

    @Test
    fun `length-prefixed output is converted, garbage is dropped`() {
        hevc.feed(lengthPrefixed(HEVC_VPS, HEVC_SPS, HEVC_PPS), BufferFlags.CODEC_CONFIG, 0)
        val out = hevc.feed(lengthPrefixed(HEVC_IDR), BufferFlags.KEY_FRAME, 10)
        assertArrayEquals(HEVC_CONFIG, out[0].toByteArray())
        assertArrayEquals(annexB(HEVC_IDR), out[1].toByteArray())
        assertEquals(2, hevc.lengthPrefixedConverted)

        assertEquals(0, hevc.feed(bytes(0x26, 0x01, 0xaf), 0, 20).size)
        assertEquals(1, hevc.malformedBuffers)
    }

    @Test
    fun `partial buffers are joined into one access unit`() {
        hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        val whole = annexB(HEVC_IDR, HEVC_TRAIL)
        assertEquals(0, hevc.feed(whole.copyOfRange(0, 6), BufferFlags.KEY_FRAME or BufferFlags.PARTIAL_FRAME, 0).size)
        val out = hevc.feed(whole.copyOfRange(6, whole.size), BufferFlags.KEY_FRAME, 0)
        assertEquals(listOf(FrameType.CONFIG, FrameType.KEY), out.types())
        assertArrayEquals(whole, out[1].toByteArray())
    }

    @Test
    fun `timestamps are mapped and non-increasing ones counted`() {
        val unknown = EncoderOutputProcessor(VideoCodec.HEVC, CaptureTimestampMapper.fixed(PtsClock.MONOTONIC, 5_000_000))
        unknown.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        assertEquals(5_001_000, unknown.feed(annexB(HEVC_IDR), BufferFlags.KEY_FRAME, 1_000).last().captureTsUs)
        unknown.feed(annexB(HEVC_TRAIL), 0, 900) // reordered (B-frame like)
        unknown.feed(annexB(HEVC_TRAIL), 0, 900)
        assertEquals(2, unknown.nonIncreasingTimestamps)
    }

    @Test
    fun `frames own direct copies of their bytes`() {
        hevc.feed(HEVC_CONFIG, BufferFlags.CODEC_CONFIG, 0)
        val src = annexB(HEVC_IDR)
        val out = hevc.feed(src, BufferFlags.KEY_FRAME, 0)
        src.fill(0)
        assertArrayEquals(annexB(HEVC_IDR), out[1].toByteArray())
        assertTrue(out.all { it.data().isDirect && it.data().isReadOnly })
    }
}
