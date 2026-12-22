package com.streamwizard.irl.media.audio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AudioSpecificConfigTest {

    private fun bytes(vararg b: Int) = ByteArray(b.size) { b[it].toByte() }

    @Test
    fun `48 kHz stereo AAC-LC is 11 90`() {
        val asc = AudioSpecificConfig.aacLc(48_000, 2)!!
        assertEquals(AudioSpecificConfig(2, 3, 2), asc)
        assertArrayEquals(bytes(0x11, 0x90), asc.toBytes())
        assertEquals(48_000, asc.sampleRate)
        assertArrayEquals(bytes(0x12, 0x08), AudioSpecificConfig.aacLc(44_100, 1)!!.toBytes())
        assertNull(AudioSpecificConfig.aacLc(47_000, 2))
    }

    @Test
    fun `parse round trip and the limits the ingest enforces`() {
        assertEquals(AudioSpecificConfig(2, 3, 2), AudioSpecificConfig.parse(bytes(0x11, 0x90)))
        assertEquals(AudioSpecificConfig(2, 3, 2), AudioSpecificConfig.parse(bytes(0x11, 0x90, 0x56, 0xe5, 0x00))) // extension ignored
        assertNull(AudioSpecificConfig.parse(bytes(0x11)))
        assertNull(AudioSpecificConfig.parse(bytes(0xf8, 0x00))) // escape object type 31
        assertNull(AudioSpecificConfig.parse(bytes(0x17, 0x90))) // explicit rate (index 15)
        assertNull(AudioSpecificConfig.parse(bytes(0x11, 0x80))) // channel config 0
        assertNull(AudioSpecificConfig.parse(bytes(0x29, 0x90))) // object type 5 (SBR)
    }

    @Test
    fun `ADTS header matches the ffmpeg-made fixture`() {
        // First header of crates/ingest/tests/fixtures/av.aac (ffmpeg aac, 48 kHz stereo): a 245-byte frame.
        val known = bytes(0xff, 0xf1, 0x4c, 0x80, 0x1e, 0xbf, 0xfc)
        assertArrayEquals(known, AudioSpecificConfig.parse(bytes(0x11, 0x90))!!.adtsHeader(245 - 7))
    }

    @Test
    fun `ADTS header length limits`() {
        val asc = AudioSpecificConfig.aacLc(48_000, 2)!!
        assertEquals(7, asc.adtsHeader(ADTS_MAX_FRAME_LEN - 7)!!.size)
        assertNull(asc.adtsHeader(ADTS_MAX_FRAME_LEN - 6))
        // 44.1 kHz mono, 100-byte payload: profile 1, index 4, channels 1, length 107.
        assertArrayEquals(bytes(0xff, 0xf1, 0x50, 0x40, 0x0d, 0x7f, 0xfc), AudioSpecificConfig.aacLc(44_100, 1)!!.adtsHeader(100))
    }

    @Test
    fun `ADTS payload offset only for one complete frame`() {
        val asc = AudioSpecificConfig.aacLc(48_000, 2)!!
        val frame = asc.adtsHeader(10)!! + ByteArray(10)
        assertEquals(7, adtsPayloadOffset(frame))
        assertNull(adtsPayloadOffset(frame + byteArrayOf(0))) // length mismatch
        assertNull(adtsPayloadOffset(ByteArray(17))) // no sync word
        assertNull(adtsPayloadOffset(bytes(0x21, 0x10, 0x05))) // a raw AU
    }
}
