package com.streamwizard.irl.media.recording

import android.media.MediaFormat
import android.media.MediaMuxer
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.VideoStreamInfo
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-122: [LocalRecorder]'s MP4 parts on Robolectric's MediaMuxer, and the snapshot decoder's input size. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LocalRecorderPartsTest {
    private val dir = Files.createTempDirectory("parts").toFile()
    private val info = VideoStreamInfo(VideoCodec.HEVC, 1920, 1080, 30)
    private val parts = CopyOnWriteArrayList<Int>()
    private val counter = AtomicInteger(1)

    private fun frame(type: FrameType, ts: Long) = EncodedFrame(type, VideoCodec.HEVC, ts, ByteBuffer.allocate(8))

    /** Video only, 1 ms parts; [hold] keeps the recorder thread waiting before part 1 opens. */
    private fun recorder(hold: CountDownLatch = CountDownLatch(0)) = LocalRecorder(
        dir, info, withAudio = false,
        debugFiles = false,
        mp4Out = { n ->
            parts += n
            if (n == 1) hold.await(5, TimeUnit.SECONDS)
            StreamRecordingLayout.Mp4("rec").output(dir, n)
        },
        partUs = 1_000,
        nextPart = counter::incrementAndGet,
    )

    private fun LocalRecorder.feedTwoKeyframes() = listOf(
        frame(FrameType.CONFIG, 0), frame(FrameType.KEY, 0), frame(FrameType.DELTA, 500),
        frame(FrameType.CONFIG, 2_000), frame(FrameType.KEY, 2_000),
    ).forEach(::onFrame)

    @Test
    fun `a keyframe past the part length starts the next part from the shared counter`() {
        val rec = recorder()
        rec.feedTwoKeyframes()
        // Written before the stop: once stopped, the queued tail is not cut any more.
        val deadline = System.nanoTime() + 5_000_000_000
        while (rec.framesWritten < 3 && System.nanoTime() < deadline) Thread.sleep(5)
        val summary = rec.stop()
        assertEquals(listOf(1, 2), parts)
        assertEquals(3, summary.videoFrames)
        assertTrue("both parts written", dir.list()!!.toSet().containsAll(setOf("rec-01.mp4", "rec-02.mp4")))
    }

    @Test
    fun `a stopped recorder cuts no part, so a video restart's next recorder has it alone`() {
        val hold = CountDownLatch(1)
        val rec = recorder(hold)
        rec.feedTwoKeyframes() // queued behind the held thread
        val done = CountDownLatch(1)
        rec.stopAsync { done.countDown() } // a video restart: the queued tail is still written
        hold.countDown()
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertEquals("the keyframe after stop stays in part 1", listOf(1), parts)
        assertEquals("part 2 is free for the next recorder", 2, counter.incrementAndGet())
    }

    /** One part through [output]; the parts reported as failed and the summary's error. */
    private fun recordOnePart(beforeStop: () -> Unit = {}, output: (String) -> Mp4Output): Pair<List<String>, String?> {
        val failed = CopyOnWriteArrayList<String>()
        val rec = LocalRecorder(dir, info, withAudio = false, debugFiles = false, mp4Out = { output("rec-0$it.mp4") }, onPartFailed = failed::add)
        rec.onFrame(frame(FrameType.CONFIG, 0))
        rec.onFrame(frame(FrameType.KEY, 0))
        val deadline = System.nanoTime() + 5_000_000_000
        while (rec.framesWritten < 1 && System.nanoTime() < deadline) Thread.sleep(5)
        beforeStop()
        val error = rec.stop().error
        return failed.toList() to error
    }

    private fun muxer(name: String) = MediaMuxer(File(dir, name).path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

    @Test
    fun `a part that cannot be finalized is reported and not kept`() {
        lateinit var muxer: MediaMuxer
        val complete = CopyOnWriteArrayList<Boolean>()
        val result = recordOnePart(beforeStop = { muxer.release() }) { name -> Mp4Output(name, { muxer(name).also { muxer = it } }, complete::add) }
        assertEquals(listOf("rec-01.mp4") to "rec-01.mp4 could not be finalized", result)
        assertEquals(listOf(false), complete)
    }

    @Test
    fun `a complete part that cannot be published is reported`() {
        val result = recordOnePart { name -> Mp4Output(name, { muxer(name) }, { throw IOException("gallery not reachable") }) }
        assertEquals(listOf("rec-01.mp4") to "rec-01.mp4 could not be saved", result)
        assertEquals(emptyList<String>() to null, recordOnePart { Mp4Output.file(File(dir, it)) })
    }

    @Test
    fun `the snapshot decoder takes a keyframe of any size`() {
        val format = KeyframeJpeg.decoderFormat("video/hevc", 1920, 1080, 3_000_123)
        assertEquals(3_000_123, format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
    }
}
