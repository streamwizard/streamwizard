package com.streamwizard.irl.media

import com.streamwizard.irl.media.NalFixtures.H264_IDR
import com.streamwizard.irl.media.NalFixtures.H264_PPS
import com.streamwizard.irl.media.NalFixtures.H264_SLICE
import com.streamwizard.irl.media.NalFixtures.H264_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_CRA
import com.streamwizard.irl.media.NalFixtures.HEVC_IDR
import com.streamwizard.irl.media.NalFixtures.HEVC_PPS
import com.streamwizard.irl.media.NalFixtures.HEVC_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_TRAIL
import com.streamwizard.irl.media.NalFixtures.HEVC_VPS
import com.streamwizard.irl.media.NalFixtures.SC3
import com.streamwizard.irl.media.NalFixtures.SC4
import com.streamwizard.irl.media.NalFixtures.bytes
import com.streamwizard.irl.media.encoder.EncoderOutputProcessor
import java.nio.ByteBuffer
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The early-exit random access check (SWIRL-373): stops at the first slice NAL. */
class AnnexBRandomAccessTest {

    private val h264Aud = bytes(0x09, 0xf0)
    private val h264Sei = bytes(0x06, 0x05, 0x01, 0x80)
    private val hevcAud = bytes(0x46, 0x01, 0x50)
    private val hevcSei = bytes(0x4e, 0x01, 0x05, 0x01, 0x80) // prefix SEI (39)

    private fun ra(codec: VideoCodec, b: ByteArray) = AnnexB.containsRandomAccess(codec, ByteBuffer.wrap(b))

    @Test
    fun `a delta frame is decided by its first slice`() {
        assertFalse(ra(VideoCodec.H264, SC4 + h264Aud + SC4 + h264Sei + SC4 + H264_SLICE))
        assertFalse(ra(VideoCodec.HEVC, SC4 + hevcAud + SC4 + hevcSei + SC4 + HEVC_TRAIL))
        // Later slices of the same picture have the same type; the scan stops at the first one.
        assertFalse(ra(VideoCodec.H264, SC4 + H264_SLICE + ByteArray(5_000) { 0x55 } + SC4 + H264_IDR))
        // No slice at all: not a random access point.
        assertFalse(ra(VideoCodec.H264, SC4 + h264Aud + SC4 + h264Sei))
        assertFalse(ra(VideoCodec.H264, bytes()))
        assertFalse(ra(VideoCodec.H264, SC4))
    }

    @Test
    fun `an IDR is found behind parameter sets, AUD and SEI`() {
        assertTrue(ra(VideoCodec.H264, SC4 + H264_SPS + SC4 + H264_PPS + SC4 + h264Sei + SC4 + H264_IDR))
        assertTrue(ra(VideoCodec.HEVC, SC4 + hevcAud + SC4 + HEVC_VPS + SC4 + HEVC_SPS + SC4 + HEVC_PPS + SC4 + hevcSei + SC4 + HEVC_IDR))
        assertTrue(ra(VideoCodec.HEVC, SC4 + HEVC_CRA + SC4 + HEVC_CRA))
    }

    @Test
    fun `3- and 4-byte start codes, trailing zeros and empty units`() {
        assertTrue(ra(VideoCodec.H264, SC3 + H264_SPS + SC3 + H264_IDR))
        assertTrue(ra(VideoCodec.H264, SC3 + H264_SPS + SC4 + H264_IDR))
        // Trailing zeros after a unit, before the next start code.
        assertTrue(ra(VideoCodec.H264, SC4 + h264Sei + bytes(0, 0, 0) + SC3 + H264_IDR))
        assertTrue(ra(VideoCodec.HEVC, SC4 + hevcSei + bytes(0, 0) + SC4 + HEVC_IDR + bytes(0, 0, 0)))
        // An empty unit (start code, then only zeros up to the next start code) is skipped, also in
        // HEVC where a 0x00 header byte would read as TRAIL_N.
        assertTrue(ra(VideoCodec.HEVC, SC3 + bytes(0, 0) + SC4 + HEVC_IDR))
        assertTrue(ra(VideoCodec.H264, SC3 + bytes(0, 0, 0) + SC3 + H264_IDR))
        assertFalse(ra(VideoCodec.HEVC, SC4 + bytes(0, 0, 0)))
        // A real HEVC TRAIL_N (header 00 01) is a slice, not an empty unit.
        assertFalse(ra(VideoCodec.HEVC, SC3 + bytes(0x00, 0x01, 0xd0) + SC4 + HEVC_IDR))
        // Junk before the first start code is ignored.
        assertTrue(ra(VideoCodec.H264, bytes(0x65, 0x41) + SC4 + H264_IDR))
        assertFalse(ra(VideoCodec.H264, bytes(0x65, 0x41) + SC4 + H264_SLICE))
    }

    @Test
    fun `a direct buffer is read from its position and not moved`() {
        val data = bytes(0x65, 0x65, 0x65) + SC4 + H264_SLICE
        val direct = ByteBuffer.allocateDirect(data.size).put(data)
        direct.position(3)
        assertFalse(AnnexB.containsRandomAccess(VideoCodec.H264, direct))
        assertEquals(3, direct.position())
    }

    @Test
    fun `same answer as scanning every unit, for single-picture access units`() {
        val rnd = Random(373)
        for (codec in VideoCodec.entries) {
            val nonVcl = if (codec == VideoCodec.H264) listOf(h264Aud, h264Sei, H264_SPS, H264_PPS) else listOf(hevcAud, hevcSei, HEVC_VPS, HEVC_SPS, HEVC_PPS)
            val slices = if (codec == VideoCodec.H264) listOf(H264_IDR, H264_SLICE) else listOf(HEVC_IDR, HEVC_CRA, HEVC_TRAIL)
            repeat(2_000) {
                var au = ByteArray(0)
                fun sc() = if (rnd.nextBoolean()) SC3 else SC4
                fun zeros() = ByteArray(rnd.nextInt(3))
                repeat(rnd.nextInt(4)) { au += sc() + nonVcl.random(rnd) + zeros() }
                if (rnd.nextInt(5) == 0) au += SC3 + zeros() // maybe an empty unit
                val slice = slices.random(rnd)
                repeat(rnd.nextInt(4)) { au += sc() + slice + ByteArray(rnd.nextInt(20)) { (1 + rnd.nextInt(255)).toByte() } + zeros() }
                val full = AnnexB.nalTypes(codec, ByteBuffer.wrap(au)).any { AnnexB.isRandomAccess(codec, it) }
                assertEquals("au ${au.joinToString(" ") { "%02x".format(it) }}", full, ra(codec, au))
            }
        }
    }

    @Test
    fun `an IDR with in-band parameter sets but no key flag is a keyframe with config`() {
        val p = EncoderOutputProcessor(VideoCodec.H264, CaptureTimestampMapper.fixed(PtsClock.BOOTTIME))
        val out = p.process(ByteBuffer.wrap(SC4 + H264_SPS + SC3 + H264_PPS + SC4 + H264_IDR), 0, 5)
        assertEquals(listOf(FrameType.CONFIG, FrameType.KEY), out.map { it.type })
        assertEquals(FrameType.DELTA, p.process(ByteBuffer.wrap(SC4 + h264Aud + SC4 + H264_SLICE), 0, 6).last().type)
    }
}
