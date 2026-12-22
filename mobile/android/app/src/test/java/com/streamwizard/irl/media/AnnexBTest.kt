package com.streamwizard.irl.media

import com.streamwizard.irl.media.NalFixtures.H264_CONFIG
import com.streamwizard.irl.media.NalFixtures.H264_IDR
import com.streamwizard.irl.media.NalFixtures.H264_PPS
import com.streamwizard.irl.media.NalFixtures.H264_SLICE
import com.streamwizard.irl.media.NalFixtures.H264_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_CONFIG
import com.streamwizard.irl.media.NalFixtures.HEVC_CRA
import com.streamwizard.irl.media.NalFixtures.HEVC_IDR
import com.streamwizard.irl.media.NalFixtures.HEVC_PPS
import com.streamwizard.irl.media.NalFixtures.HEVC_SPS
import com.streamwizard.irl.media.NalFixtures.HEVC_TRAIL
import com.streamwizard.irl.media.NalFixtures.HEVC_VPS
import com.streamwizard.irl.media.NalFixtures.SC3
import com.streamwizard.irl.media.NalFixtures.annexB
import com.streamwizard.irl.media.NalFixtures.bytes
import com.streamwizard.irl.media.NalFixtures.lengthPrefixed
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AnnexBTest {

    private fun buf(b: ByteArray) = ByteBuffer.wrap(b)

    @Test
    fun `start codes are recognised`() {
        assertTrue(AnnexB.startsWithStartCode(buf(bytes(0, 0, 1, 0x65))))
        assertTrue(AnnexB.startsWithStartCode(buf(bytes(0, 0, 0, 1, 0x65))))
        assertFalse(AnnexB.startsWithStartCode(buf(bytes(0, 0, 2, 0x65))))
        assertFalse(AnnexB.startsWithStartCode(buf(bytes(0x65, 0, 0, 1))))
        assertFalse(AnnexB.startsWithStartCode(buf(bytes(0, 0))))
    }

    @Test
    fun `nal units split on 3 and 4 byte start codes and drop trailing zeros`() {
        val data = SC3 + H264_SPS + bytes(0, 0) + NalFixtures.SC4 + H264_PPS + SC3 + H264_IDR
        val b = buf(data)
        val units = AnnexB.nalUnits(b).map { data.copyOfRange(it.start, it.end) }
        assertEquals(3, units.size)
        assertArrayEquals(H264_SPS, units[0])
        assertArrayEquals(H264_PPS, units[1])
        assertArrayEquals(H264_IDR, units[2])
    }

    @Test
    fun `garbage before the first start code is skipped`() {
        val data = bytes(7, 7) + SC3 + H264_SLICE
        assertEquals(listOf(1), AnnexB.nalTypes(VideoCodec.H264, buf(data)))
    }

    @Test
    fun `functions honour the buffer position and do not move it`() {
        val data = bytes(9, 9, 9) + annexB(H264_SPS)
        val b = ByteBuffer.wrap(data).position(3) as ByteBuffer
        assertTrue(AnnexB.startsWithStartCode(b))
        assertEquals(VideoCodec.H264, AnnexB.detectCodec(b))
        assertEquals(3, b.position())
    }

    @Test
    fun `codec detection follows the ingest rules`() {
        assertEquals(VideoCodec.H264, AnnexB.detectCodec(buf(H264_CONFIG)))
        assertEquals(VideoCodec.HEVC, AnnexB.detectCodec(buf(HEVC_CONFIG)))
        assertEquals(VideoCodec.HEVC, AnnexB.detectCodec(buf(annexB(HEVC_SPS, HEVC_PPS))))
        // PPS first, a slice first, no start code, empty, forbidden bit, HEVC temporal id 0.
        assertNull(AnnexB.detectCodec(buf(annexB(H264_PPS))))
        assertNull(AnnexB.detectCodec(buf(annexB(H264_IDR))))
        assertNull(AnnexB.detectCodec(buf(H264_SPS)))
        assertNull(AnnexB.detectCodec(buf(ByteArray(0))))
        assertNull(AnnexB.detectCodec(buf(annexB(bytes(0xe7, 0x42)))))
        assertNull(AnnexB.detectCodec(buf(annexB(bytes(0x40, 0x00, 0x0c)))))
    }

    @Test
    fun `nal types, parameter sets and random access per codec`() {
        assertEquals(listOf(32, 33, 34, 19), AnnexB.nalTypes(VideoCodec.HEVC, buf(HEVC_CONFIG + annexB(HEVC_IDR))))
        assertTrue(AnnexB.containsRandomAccess(VideoCodec.HEVC, buf(annexB(HEVC_IDR))))
        assertTrue(AnnexB.containsRandomAccess(VideoCodec.HEVC, buf(annexB(HEVC_CRA))))
        assertFalse(AnnexB.containsRandomAccess(VideoCodec.HEVC, buf(annexB(HEVC_TRAIL))))
        assertTrue(AnnexB.containsRandomAccess(VideoCodec.H264, buf(annexB(H264_IDR))))
        assertFalse(AnnexB.containsRandomAccess(VideoCodec.H264, buf(annexB(H264_SLICE))))
        assertTrue(AnnexB.isParameterSet(VideoCodec.HEVC, 32))
        assertFalse(AnnexB.isParameterSet(VideoCodec.HEVC, 7))
        assertTrue(AnnexB.isParameterSet(VideoCodec.H264, 8))
    }

    @Test
    fun `in-band parameter sets are extracted with 4-byte start codes`() {
        val au = buf(SC3 + HEVC_VPS + SC3 + HEVC_SPS + SC3 + HEVC_PPS + SC3 + HEVC_IDR)
        assertArrayEquals(HEVC_CONFIG, AnnexB.parameterSets(VideoCodec.HEVC, au))
        assertNull(AnnexB.parameterSets(VideoCodec.HEVC, buf(annexB(HEVC_TRAIL))))
        assertArrayEquals(H264_CONFIG, AnnexB.parameterSets(VideoCodec.H264, buf(annexB(H264_SPS, H264_PPS, H264_IDR))))
    }

    @Test
    fun `length-prefixed buffers convert to annex b`() {
        val lp = lengthPrefixed(H264_SPS, H264_PPS, H264_IDR)
        assertEquals(AnnexB.Format.LENGTH_PREFIXED, AnnexB.classify(buf(lp)))
        assertArrayEquals(annexB(H264_SPS, H264_PPS, H264_IDR), AnnexB.lengthPrefixedToAnnexB(buf(lp)))
    }

    @Test
    fun `lengths that do not tile the buffer are not length-prefixed`() {
        assertNull(AnnexB.lengthPrefixedToAnnexB(buf(bytes(0, 0, 0, 9, 0x65, 0x88))))
        assertNull(AnnexB.lengthPrefixedToAnnexB(buf(bytes(0, 0, 0, 0))))
        assertNull(AnnexB.lengthPrefixedToAnnexB(buf(ByteArray(0))))
        assertEquals(AnnexB.Format.INVALID, AnnexB.classify(buf(bytes(0x65, 0x88, 0x84))))
    }

    @Test
    fun `annex b is preferred for 4-byte start codes and 3-byte codes that do not tile`() {
        assertEquals(AnnexB.Format.ANNEX_B, AnnexB.classify(buf(annexB(H264_IDR))))
        assertEquals(AnnexB.Format.ANNEX_B, AnnexB.classify(buf(SC3 + H264_IDR)))
        // A 300-byte NAL length-prefixed starts with 00 00 01 2c, which tiles exactly.
        val big = ByteArray(300) { if (it == 0) 0x65 else 0x11 }
        assertEquals(AnnexB.Format.LENGTH_PREFIXED, AnnexB.classify(buf(lengthPrefixed(big))))
    }

    @Test
    fun `split with start codes returns each nal unit`() {
        val parts = AnnexB.splitWithStartCodes(buf(SC3 + H264_SPS + SC3 + H264_PPS))
        assertEquals(2, parts.size)
        assertArrayEquals(annexB(H264_SPS), parts[0])
        assertArrayEquals(annexB(H264_PPS), parts[1])
    }
}
