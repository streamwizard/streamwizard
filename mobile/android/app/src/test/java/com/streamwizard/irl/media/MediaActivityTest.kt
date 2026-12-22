package com.streamwizard.irl.media

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaActivityTest {

    private fun frame(type: FrameType) = EncodedFrame(
        type,
        if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC,
        captureTsUs = 1,
        bytes = ByteBuffer.allocateDirect(4),
    )

    @Test
    fun `pictures and audio frames note their arrival time, config frames do not`() {
        var now = 5_000L
        val a = MediaActivity { now }
        assertNull(a.lastVideoUs)
        assertNull(a.lastAudioUs)
        a.onFrame(frame(FrameType.CONFIG))
        a.onFrame(frame(FrameType.AUDIO_CONFIG))
        assertNull("parameter sets are not pictures", a.lastVideoUs)
        assertNull(a.lastAudioUs)
        a.onFrame(frame(FrameType.KEY))
        now = 6_000
        a.onFrame(frame(FrameType.AUDIO))
        assertEquals(5_000L, a.lastVideoUs)
        assertEquals("arrival time, not the capture timestamp", 6_000L, a.lastAudioUs)
        now = 7_000
        a.onFrame(frame(FrameType.DELTA))
        assertEquals(7_000L, a.lastVideoUs)
    }
}
