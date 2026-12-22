package com.streamwizard.irl.media

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameTypeTest {

    @Test
    fun `wire values match protocol FrameType`() {
        // crates/protocol/src/media.rs: VideoKey 1, VideoDelta 2, VideoConfig 3, Audio 4, AudioConfig 5.
        assertEquals(
            mapOf(FrameType.KEY to 1, FrameType.DELTA to 2, FrameType.CONFIG to 3, FrameType.AUDIO to 4, FrameType.AUDIO_CONFIG to 5),
            FrameType.entries.associateWith { it.wireValue },
        )
        FrameType.entries.forEach { assertEquals(it, FrameType.fromWire(it.wireValue)) }
        assertNull(FrameType.fromWire(0))
        assertNull(FrameType.fromWire(6))
    }

    @Test
    fun `audio and video kinds`() {
        assertTrue(FrameType.AUDIO.isAudio && FrameType.AUDIO_CONFIG.isAudio)
        assertTrue(listOf(FrameType.KEY, FrameType.DELTA, FrameType.CONFIG).all { it.isVideo })
        assertEquals(listOf(FrameType.KEY, FrameType.DELTA), FrameType.entries.filter { it.isPicture })
    }

    @Test(expected = IllegalArgumentException::class)
    fun `an audio frame needs an audio codec`() {
        EncodedFrame(FrameType.AUDIO, VideoCodec.HEVC, 0, ByteBuffer.allocate(1))
    }

    @Test
    fun `video stats and the sensor check ignore audio frames`() {
        val stats = FrameStats()
        val check = SensorTimestampCheck(TimestampRing(4)) { 0 }
        listOf(
            EncodedFrame(FrameType.AUDIO_CONFIG, AudioCodec.AAC_LC, 0, ByteBuffer.allocate(2)),
            EncodedFrame(FrameType.AUDIO, AudioCodec.AAC_LC, 0, ByteBuffer.allocate(300)),
        ).forEach {
            stats.onFrame(it)
            check.onFrame(it)
        }
        val s = stats.snapshot()
        assertEquals(0, s.frames + s.configs + s.bytes)
        assertEquals(0, check.checked)
        assertFalse(s.lastFrameTsUs != null)
    }

    @Test
    fun `restamped keeps the bytes`() {
        val f = EncodedFrame(FrameType.AUDIO_CONFIG, AudioCodec.AAC_LC, 5, ByteBuffer.wrap(byteArrayOf(0x11, 0x90.toByte())))
        val r = f.restamped(99)
        assertEquals(99, r.captureTsUs)
        assertEquals(f.data(), r.data())
    }
}
