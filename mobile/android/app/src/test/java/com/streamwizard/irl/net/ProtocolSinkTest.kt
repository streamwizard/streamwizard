package com.streamwizard.irl.net

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.AvFanOut
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private val ASC = byteArrayOf(0x11, 0x90.toByte())

private fun f(type: FrameType, ts: Long, bytes: ByteArray = byteArrayOf(1)) =
    EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, ByteBuffer.wrap(bytes))

private fun List<EncodedFrame>.desc() = map { "${it.type.name.lowercase()}@${it.captureTsUs}" }

private class RecordingUplink(var accept: Boolean = true) : FrameUplink {
    val frames = CopyOnWriteArrayList<EncodedFrame>()
    override fun send(frame: EncodedFrame): Boolean {
        frames += frame
        return accept
    }
}

class ProtocolSinkTest {

    private var now = 0L
    private val uplink = RecordingUplink()
    private val sink = ProtocolSink(uplink, maxWaitUs = 200_000, clockUs = { now })

    @Test
    fun `arrival order of the two encoders goes out in capture order`() {
        // Audio arrives ahead of video (the video encoder is slower).
        sink.onFrame(f(FrameType.AUDIO_CONFIG, 0, ASC))
        sink.onFrame(f(FrameType.AUDIO, 0))
        sink.onFrame(f(FrameType.AUDIO, 21_333))
        sink.onFrame(f(FrameType.AUDIO, 42_666))
        sink.onFrame(f(FrameType.CONFIG, 0))
        sink.onFrame(f(FrameType.KEY, 0))
        sink.onFrame(f(FrameType.DELTA, 33_333))
        sink.onFrame(f(FrameType.AUDIO, 64_000))
        sink.onFrame(f(FrameType.DELTA, 66_666))
        sink.stop()
        assertEquals(
            listOf(
                "audio_config@0", "config@0", "key@0", "audio@0", "audio@21333", "delta@33333",
                "audio@42666", "audio@64000", "delta@66666",
            ),
            uplink.frames.desc(),
        )
        assertTrue(uplink.frames.zipWithNext().all { (a, b) -> a.captureTsUs <= b.captureTsUs })
    }

    @Test
    fun `frames go out as soon as capture order is certain, not at stop`() {
        sink.onFrame(f(FrameType.CONFIG, 0))
        sink.onFrame(f(FrameType.KEY, 0))
        assertTrue("video waits for audio", uplink.frames.isEmpty())
        sink.onFrame(f(FrameType.AUDIO, 10_000))
        assertEquals(listOf("config@0", "key@0"), uplink.frames.desc())
        sink.onFrame(f(FrameType.DELTA, 33_333))
        assertEquals(listOf("config@0", "key@0", "audio@10000"), uplink.frames.desc())
    }

    @Test
    fun `audio config is re-placed before every video config, repeats from the fan-out only refresh it`() {
        val fanOut = AvFanOut()
        fanOut.add(sink)
        fanOut.onFrame(f(FrameType.AUDIO_CONFIG, 5, ASC))
        fanOut.onFrame(f(FrameType.AUDIO, 5))
        fanOut.onFrame(f(FrameType.CONFIG, 0))
        fanOut.onFrame(f(FrameType.KEY, 0))
        fanOut.onFrame(f(FrameType.DELTA, 33_333))
        fanOut.onFrame(f(FrameType.AUDIO, 21_338))
        fanOut.onFrame(f(FrameType.CONFIG, 2_000_000))
        fanOut.onFrame(f(FrameType.KEY, 2_000_000))
        fanOut.onFrame(f(FrameType.AUDIO, 2_000_005))
        sink.stop()
        assertEquals(
            listOf(
                "audio_config@0", "config@0", "key@0", "audio@5", "audio@21338", "delta@33333",
                "audio_config@2000000", "config@2000000", "key@2000000", "audio@2000005",
            ),
            uplink.frames.desc(),
        )
        assertEquals(ByteBuffer.wrap(ASC), uplink.frames[0].data())
        val types = sink.snapshot().perType
        assertEquals(2, types.getValue(FrameType.AUDIO_CONFIG).forwarded)
        assertEquals(2, types.getValue(FrameType.CONFIG).forwarded)
        assertEquals(3, types.getValue(FrameType.AUDIO).forwarded)
    }

    @Test
    fun `wire values go to the uplink unchanged`() {
        val native = FakeSenderNative()
        val u = ProtocolUplink(FakeEncoder(), native, Dispatchers.IO, log = {})
        assertTrue(runBlocking { u.start(session(), IngestEndpoint("127.0.0.1", 7000)) })
        val s = ProtocolSink(u, clockUs = { now })
        s.setAudioActive(true)
        s.onFrame(f(FrameType.AUDIO_CONFIG, 0, ASC))
        s.onFrame(f(FrameType.CONFIG, 0))
        s.onFrame(f(FrameType.KEY, 0))
        s.onFrame(f(FrameType.AUDIO, 1))
        s.onFrame(f(FrameType.DELTA, 2))
        s.stop()
        assertEquals(listOf(5, 3, 1, 4, 2), native.sent.map { it.frameType })
        assertEquals(listOf(0L, 0L, 0L, 1L, 2L), native.sent.map { it.captureTsUs })
        assertEquals(5, s.snapshot().accepted)
        u.close()
    }

    @Test
    fun `without audio video is never held`() {
        sink.setAudioActive(false)
        sink.onFrame(f(FrameType.CONFIG, 0))
        sink.onFrame(f(FrameType.KEY, 0))
        sink.onFrame(f(FrameType.DELTA, 33_333))
        assertEquals(listOf("config@0", "key@0", "delta@33333"), uplink.frames.desc())
    }

    @Test
    fun `audio going inactive releases held video at once`() {
        sink.onFrame(f(FrameType.KEY, 0))
        assertTrue(uplink.frames.isEmpty())
        sink.setAudioActive(false)
        assertEquals(listOf("key@0"), uplink.frames.desc())
    }

    @Test
    fun `video going inactive releases held audio at once, and later audio is never held`() {
        assertTrue(sink.snapshot().videoActive)
        sink.onFrame(f(FrameType.AUDIO, 0))
        now = 30_000
        sink.onFrame(f(FrameType.AUDIO, 21_333))
        assertTrue("audio waits for video", uplink.frames.isEmpty())
        now = 50_000
        sink.setVideoActive(false)
        assertEquals(listOf("audio@0", "audio@21333"), uplink.frames.desc())
        assertEquals(false, sink.snapshot().videoActive)
        now = 72_000
        sink.onFrame(f(FrameType.AUDIO, 42_666))
        assertEquals("released at its arrival, not 200 ms later", 3, uplink.frames.size)
        assertEquals(0, sink.snapshot().lateFrames)
    }

    @Test
    fun `video active again orders the restarted video against audio, no late frame`() {
        sink.setVideoActive(false)
        sink.onFrame(f(FrameType.AUDIO, 1_000_000))
        // The restart begins at 1.05 s: the lane is active before the camera opens.
        now = 1_050_000
        sink.setVideoActive(true)
        now = 1_060_000
        sink.onFrame(f(FrameType.AUDIO, 1_030_000))
        assertEquals("held for video again", listOf("audio@1000000"), uplink.frames.desc())
        // The new camera's first exposure is after the restart began.
        now = 1_200_000
        sink.onFrame(f(FrameType.CONFIG, 1_150_000))
        sink.onFrame(f(FrameType.KEY, 1_150_000))
        sink.onFrame(f(FrameType.AUDIO, 1_160_000))
        sink.onFrame(f(FrameType.DELTA, 1_183_333))
        assertEquals(listOf("audio@1000000", "audio@1030000", "config@1150000", "key@1150000", "audio@1160000"), uplink.frames.desc())
        assertEquals(0, sink.snapshot().lateFrames)
        assertTrue(sink.snapshot().videoActive)
    }

    @Test
    fun `a stalled lane holds the other at most maxWait, then poll releases it`() {
        sink.onFrame(f(FrameType.KEY, 0))
        now = 199_999
        sink.poll()
        assertTrue(uplink.frames.isEmpty())
        now = 200_000
        sink.poll()
        assertEquals(listOf("key@0"), uplink.frames.desc())
        // Audio from before the released video comes late: sent at once, counted.
        sink.onFrame(f(FrameType.AUDIO, -10))
        assertEquals(listOf("key@0", "audio@-10"), uplink.frames.desc())
        assertEquals(1, sink.snapshot().lateFrames)
    }

    @Test
    fun `the ticker polls without any new frame`() {
        val released = CountDownLatch(1)
        val u = FrameUplink { released.countDown(); true }
        var clock = 0L
        val s = ProtocolSink(u, maxWaitUs = 1_000, clockUs = { clock })
        s.onFrame(f(FrameType.KEY, 0))
        clock = 10_000
        s.startTicker(periodMs = 5)
        assertTrue(released.await(5, TimeUnit.SECONDS))
        s.stop()
    }

    @Test
    fun `stop flushes what the merger holds and ignores later frames`() {
        sink.onFrame(f(FrameType.KEY, 0))
        sink.onFrame(f(FrameType.AUDIO, 50))
        assertEquals(listOf("key@0"), uplink.frames.desc())
        sink.stop()
        assertEquals(listOf("key@0", "audio@50"), uplink.frames.desc())
        sink.stop()
        sink.onFrame(f(FrameType.DELTA, 100))
        sink.poll()
        sink.setAudioActive(false)
        assertEquals(2, uplink.frames.size)
    }

    @Test
    fun `drops and uplink exceptions are counted, never thrown to the encoder`() {
        sink.setAudioActive(false)
        uplink.accept = false
        sink.onFrame(f(FrameType.KEY, 0))
        val throwing = ProtocolSink({ throw IllegalStateException("boom") }, clockUs = { now })
        throwing.setAudioActive(false)
        throwing.onFrame(f(FrameType.KEY, 0))
        throwing.onFrame(f(FrameType.DELTA, 1))
        assertEquals(1, sink.snapshot().forwarded)
        assertEquals(0, sink.snapshot().accepted)
        assertEquals(2, throwing.snapshot().errors)
        assertEquals(2, throwing.snapshot().perType.getValue(FrameType.KEY).forwarded + throwing.snapshot().perType.getValue(FrameType.DELTA).forwarded)
    }

    @Test
    fun `encoder threads feeding concurrently keep each lane in order`() {
        val sink = ProtocolSink(uplink, maxWaitUs = 50_000, clockUs = { System.nanoTime() / 1_000 })
        val video = Thread {
            repeat(300) { i -> sink.onFrame(f(if (i % 60 == 0) FrameType.KEY else FrameType.DELTA, i * 33_333L)) }
        }
        val audio = Thread {
            repeat(470) { i -> sink.onFrame(f(FrameType.AUDIO, i * 21_333L)) }
        }
        video.start()
        audio.start()
        video.join()
        audio.join()
        sink.stop()
        val v = uplink.frames.filter { it.type.isVideo }.map { it.captureTsUs }
        val a = uplink.frames.filter { it.type.isAudio }.map { it.captureTsUs }
        assertEquals(300, v.size)
        assertEquals(470, a.size)
        assertEquals(v.sorted(), v)
        assertEquals(a.sorted(), a)
    }
}
