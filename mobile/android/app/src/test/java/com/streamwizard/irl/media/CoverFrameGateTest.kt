package com.streamwizard.irl.media

import com.streamwizard.irl.media.gl.StreamCover
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-379: no camera picture captured after a cover went on (without a stage) reaches the stream. */
class CoverFrameGateTest {
    private var keyframes = 0
    private val gate = CoverFrameGate(requestKeyframe = { keyframes++ })
    private val got = mutableListOf<String>()
    private var sink = newEncoder()

    private fun newEncoder() = gate.guard { got += "${it.type} ${it.captureTsUs}" }
    private fun video(type: FrameType, ts: Long) = EncodedFrame(type, VideoCodec.HEVC, ts, ByteBuffer.allocate(1))
    private fun audio(ts: Long) = EncodedFrame(FrameType.AUDIO, AudioCodec.AAC_LC, ts, ByteBuffer.allocate(1))
    private fun send(type: FrameType, ts: Long) = sink.onFrame(video(type, ts))

    /** A cover tap while bypassed: no stage draws it. */
    private fun on(ts: Long, cover: StreamCover = StreamCover.Privacy) = gate.setCover(cover, ts) { false }

    @Test
    fun `open, every frame goes on`() {
        send(FrameType.KEY, 5)
        send(FrameType.DELTA, 6)
        assertEquals(listOf("KEY 5", "DELTA 6"), got)
    }

    @Test
    fun `a cover without a stage cuts video from the tap on, earlier video and audio go on`() {
        on(1_000)
        send(FrameType.DELTA, 999)
        send(FrameType.DELTA, 1_000)
        send(FrameType.CONFIG, 2_000)
        send(FrameType.KEY, 2_000)
        sink.onFrame(audio(2_000))
        assertEquals(listOf("DELTA 999", "AUDIO 2000"), got)
        assertEquals(3L, gate.dropped)
    }

    @Test
    fun `a cover a stage draws cuts nothing`() {
        gate.setCover(StreamCover.Privacy, 1_000) { true }
        assertNull(gate.cutFromUs)
    }

    @Test
    fun `on, off, on before the switch thread settles, the gate stays cut (A)`() {
        on(1_000)
        gate.setCover(StreamCover.None, 1_100) { false }
        on(1_200, StreamCover.StartingSoon)
        // The first tap's settle runs only now, under the lock: it sees the cover that is on.
        assertTrue("restart with the stage", gate.settle(stageDraws = false))
        send(FrameType.DELTA, 1_300)
        assertTrue(got.isEmpty())
        assertEquals(1_000L, gate.cutFromUs)
    }

    @Test
    fun `off settles open, and a tap after the lift cuts afresh`() {
        on(1_000)
        gate.setCover(StreamCover.None, 1_100) { false }
        assertFalse(gate.settle(stageDraws = false))
        assertNull(gate.cutFromUs)
        on(2_000)
        assertEquals(2_000L, gate.cutFromUs)
    }

    @Test
    fun `a new bypassed run without a cover lifts a leftover cut, its CONFIG and KEY go out (B)`() {
        on(1_000)
        send(FrameType.DELTA, 1_500)
        gate.setCover(StreamCover.None, 1_600) { false }
        sink = newEncoder()
        gate.started(stageDraws = false, 2_000)
        send(FrameType.CONFIG, 2_100)
        send(FrameType.KEY, 2_100)
        send(FrameType.DELTA, 2_133)
        assertEquals(listOf("CONFIG 2100", "KEY 2100", "DELTA 2133"), got)
    }

    @Test
    fun `a new bypassed run with the cover on stays cut, one with the stage opens`() {
        gate.setCover(StreamCover.Privacy, 500) { true }
        gate.started(stageDraws = false, 1_000)
        assertEquals(1_000L, gate.cutFromUs)
        gate.started(stageDraws = true, 2_000)
        assertNull(gate.cutFromUs)
    }

    @Test
    fun `after a lift on the running encoder video passes from the next CONFIG, with a keyframe asked (C)`() {
        on(1_000)
        send(FrameType.DELTA, 1_000)
        gate.setCover(StreamCover.None, 1_100) { false }
        assertFalse(gate.settle(stageDraws = false))
        assertEquals(1, keyframes)
        assertEquals("reset on lift", 0L, gate.dropped)
        // Lifted between a CONFIG and its KEY: that KEY alone must not go out either.
        send(FrameType.KEY, 1_200)
        send(FrameType.DELTA, 1_233)
        send(FrameType.CONFIG, 1_300)
        send(FrameType.KEY, 1_300)
        send(FrameType.DELTA, 1_333)
        assertEquals(listOf("CONFIG 1300", "KEY 1300", "DELTA 1333"), got)
    }

    @Test
    fun `a lift with nothing dropped asks for no keyframe and waits for nothing`() {
        on(1_000)
        gate.setCover(StreamCover.None, 1_100) { false }
        gate.settle(stageDraws = false)
        send(FrameType.DELTA, 1_200)
        assertEquals(0, keyframes)
        assertEquals(listOf("DELTA 1200"), got)
    }

    @Test
    fun `a late frame of an older encoder never passes`() {
        val old = sink
        sink = newEncoder()
        old.onFrame(video(FrameType.KEY, 10))
        old.onFrame(audio(10))
        send(FrameType.KEY, 11)
        assertEquals(listOf("AUDIO 10", "KEY 11"), got)
    }

    @Test
    fun `old-encoder drops do not make a later uncut lift wait for a keyframe`() {
        val old = sink
        sink = newEncoder()
        old.onFrame(video(FrameType.DELTA, 10))
        // A cover on and off on a staged run: no cut, so the settle lifts nothing.
        gate.setCover(StreamCover.Privacy, 20) { true }
        gate.setCover(StreamCover.None, 30) { true }
        gate.settle(stageDraws = true)
        send(FrameType.DELTA, 40)
        assertEquals(0, keyframes)
        assertEquals(listOf("DELTA 40"), got)
    }
}
