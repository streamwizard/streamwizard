package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RecordingGateTest {

    private fun frame(type: FrameType, ts: Long = 0) =
        EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, ByteBuffer.allocate(1))

    private fun List<EncodedFrame>.desc() = map { "${it.type.name.lowercase()}@${it.captureTsUs}" }

    @Test
    fun `recording starts at the first config frame and then takes everything`() {
        val gate = RecordingGate()
        val accepted = listOf(FrameType.DELTA, FrameType.DELTA, FrameType.CONFIG, FrameType.KEY, FrameType.DELTA, FrameType.CONFIG, FrameType.KEY)
            .map { gate.accept(frame(it)).isNotEmpty() }
        assertEquals(listOf(false, false, true, true, true, true, true), accepted)
    }

    @Test
    fun `audio that arrived before the video config is kept from the start on`() {
        val gate = RecordingGate()
        assertNull(gate.startTsUs)
        val before = listOf(
            frame(FrameType.AUDIO_CONFIG, 0),
            frame(FrameType.AUDIO, 900),
            frame(FrameType.DELTA, 950),
            frame(FrameType.AUDIO, 980),
            frame(FrameType.AUDIO, 1_010), // captured after the keyframe, arrives before it
            frame(FrameType.AUDIO, 1_030),
        ).flatMap(gate::accept)
        assertEquals(emptyList<String>(), before.desc())
        val open = gate.accept(frame(FrameType.CONFIG, 1_000))
        assertEquals(listOf("config@1000", "audio_config@0", "audio@1010", "audio@1030"), open.desc())
        assertEquals(1_000L, gate.startTsUs)
        assertEquals(listOf("key@1000"), gate.accept(frame(FrameType.KEY, 1_000)).desc())
        // Late audio from before the start is dropped, later audio passes.
        assertEquals(emptyList<String>(), gate.accept(frame(FrameType.AUDIO, 990)).desc())
        assertEquals(listOf("audio@1050"), gate.accept(frame(FrameType.AUDIO, 1_050)).desc())
    }

    @Test
    fun `the audio preroll is bounded`() {
        val gate = RecordingGate(prerollUs = 100)
        (0..1_000L step 10).forEach { gate.accept(frame(FrameType.AUDIO, it)) }
        // Only the last 100 us were kept; the config at 0 opens with what is at or after it.
        val open = gate.accept(frame(FrameType.CONFIG, 0))
        assertEquals((900..1_000L step 10).map { "audio@$it" }, open.drop(1).desc())
    }
}
