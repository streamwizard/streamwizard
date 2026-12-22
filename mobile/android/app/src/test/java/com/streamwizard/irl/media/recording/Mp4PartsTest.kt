package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.io.File
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-122: MP4 parts of the streamer's recording, snapshots' keyframe grab and NV21. */
class Mp4PartsTest {

    private fun frame(type: FrameType, ts: Long) =
        EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, ByteBuffer.allocate(1))

    private fun List<EncodedFrame>.desc() = map { "${it.type.name.lowercase()}@${it.captureTsUs}" }

    @Test
    fun `a part ends at the first keyframe after its length and the next starts with sound`() {
        val parts = Mp4Parts(partUs = 10_000, keepAudioUs = 3_000)
        // Fan-out order: the repeated audio config right before each video config.
        assertNull(parts.cut(frame(FrameType.AUDIO_CONFIG, 0)))
        assertNull("the first config opens part 1", parts.cut(frame(FrameType.CONFIG, 0)))
        assertNull(parts.cut(frame(FrameType.KEY, 0)))
        for (ts in 1_000L..9_000L step 1_000) assertNull(parts.cut(frame(FrameType.AUDIO, ts)))
        assertNull("too early for a new part", parts.cut(frame(FrameType.CONFIG, 8_000)))
        // Audio runs ahead of video: captured after the next keyframe, it arrives before it.
        assertNull(parts.cut(frame(FrameType.AUDIO, 10_000)))
        assertNull(parts.cut(frame(FrameType.AUDIO, 11_000)))
        assertNull(parts.cut(frame(FrameType.AUDIO_CONFIG, 10_500)))
        val opening = parts.cut(frame(FrameType.CONFIG, 10_500))
        assertEquals(listOf("audio_config@10500", "audio@11000"), opening?.desc())
        assertNull("part 2 runs from 10.5 ms", parts.cut(frame(FrameType.CONFIG, 20_000)))
        assertNull(parts.cut(frame(FrameType.AUDIO_CONFIG, 20_500)))
        assertEquals("audio older than the cut is not repeated", listOf("audio_config@20500"), parts.cut(frame(FrameType.CONFIG, 20_500))?.desc())
    }

    @Test
    fun `the layouts place the parts`() {
        val dir = File("rec")
        assertEquals(dir, StreamRecordingLayout.Debug.partDir(dir, 1))
        assertEquals(File(dir, "part-3"), StreamRecordingLayout.Debug.partDir(dir, 3))
        assertEquals(dir, StreamRecordingLayout.Mp4("StreamWizard-x").partDir(dir, 3))
        assertEquals("StreamWizard-20261202-213000-02.mp4", StreamRecordingPolicy.mp4PartName("StreamWizard-20261202-213000", 2))
    }

    @Test
    fun `the mp4 only recording needs half the space`() {
        val debug = StreamRecordingPolicy()
        val mp4 = StreamRecordingPolicy(copies = 1)
        assertEquals(debug.bytesPerMinute(6_000_000, 128_000), 2 * mp4.bytesPerMinute(6_000_000, 128_000))
        assertTrue(mp4.decideStart(true, 1_500_000_000, 6_000_000, 128_000) is StreamRecordingPolicy.StartDecision.Record)
        assertTrue(debug.decideStart(true, 1_500_000_000, 6_000_000, 128_000) is StreamRecordingPolicy.StartDecision.NotEnoughSpace)
    }

    @Test
    fun `the grab takes the first config and keyframe pair once`() {
        val got = mutableListOf<String>()
        val grab = KeyframeGrab { c, k -> got += listOf(c, k).desc() }
        listOf(frame(FrameType.KEY, 0), frame(FrameType.DELTA, 1), frame(FrameType.AUDIO, 2), frame(FrameType.CONFIG, 10), frame(FrameType.AUDIO, 11), frame(FrameType.KEY, 10))
            .forEach(grab::onFrame)
        grab.onFrame(frame(FrameType.CONFIG, 20))
        grab.onFrame(frame(FrameType.KEY, 20))
        assertEquals(listOf("config@10", "key@10"), got)
        assertFalse("done: nothing left to cancel", grab.cancel())
        val idle = KeyframeGrab { _, _ -> got += "late" }
        assertTrue(idle.cancel())
        idle.onFrame(frame(FrameType.CONFIG, 30))
        idle.onFrame(frame(FrameType.KEY, 30))
        assertEquals(2, got.size)
    }

    @Test
    fun `nv21 takes the crop window from planar and semi-planar layouts`() {
        // 4x2 luma with a 2-byte row padding, cropped to x 2..3.
        val y = YuvPlane(ByteBuffer.wrap(byteArrayOf(1, 2, 3, 4, 0, 0, 5, 6, 7, 8, 0, 0)), rowStride = 6, pixelStride = 1)
        val u = YuvPlane(ByteBuffer.wrap(byteArrayOf(10, 11)), rowStride = 2, pixelStride = 1)
        val v = YuvPlane(ByteBuffer.wrap(byteArrayOf(20, 21)), rowStride = 2, pixelStride = 1)
        assertArrayEquals(byteArrayOf(3, 4, 7, 8, 21, 11), nv21(y, u, v, width = 2, height = 2, left = 2))
        // Semi-planar (NV12-like): U and V views into one interleaved buffer, pixel stride 2.
        val uv = byteArrayOf(10, 20, 11, 21)
        val u2 = YuvPlane(ByteBuffer.wrap(uv), rowStride = 4, pixelStride = 2)
        val v2 = YuvPlane(ByteBuffer.wrap(uv, 1, 3).slice(), rowStride = 4, pixelStride = 2)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8, 20, 10, 21, 11), nv21(y, u2, v2, width = 4, height = 2))
        assertEquals("odd sizes round down", 6, nv21(y, u, v, width = 3, height = 3).size)
    }
}
