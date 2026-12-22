package com.streamwizard.irl.media

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private val ASC = byteArrayOf(0x11, 0x90.toByte())

internal fun frame(type: FrameType, ts: Long, bytes: ByteArray = byteArrayOf(1)) =
    EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, ByteBuffer.wrap(bytes))

internal fun audioConfig(ts: Long, bytes: ByteArray = ASC) = frame(FrameType.AUDIO_CONFIG, ts, bytes)

private fun List<EncodedFrame>.desc() = map { "${it.type.name.lowercase()}@${it.captureTsUs}" }

class AudioConfigRepeaterTest {

    @Test
    fun `audio config goes before every video config once audio has one`() {
        val r = AudioConfigRepeater()
        assertEquals(listOf("config@0"), r.expand(frame(FrameType.CONFIG, 0)).desc())
        assertEquals(listOf("audio_config@10"), r.expand(audioConfig(10)).desc())
        assertEquals(listOf("audio@10"), r.expand(frame(FrameType.AUDIO, 10)).desc())
        val out = r.expand(frame(FrameType.CONFIG, 2_000_000))
        assertEquals(listOf("audio_config@2000000", "config@2000000"), out.desc())
        assertEquals(ByteBuffer.wrap(ASC), out[0].data())
        assertEquals(listOf("key@2000000"), r.expand(frame(FrameType.KEY, 2_000_000)).desc())
        assertEquals(1, r.repeated)
        r.reset()
        assertEquals(listOf("config@4000000"), r.expand(frame(FrameType.CONFIG, 4_000_000)).desc())
    }
}

class CaptureOrderMergerTest {

    @Test
    fun `interleaved arrival comes out in capture order, video first on ties`() {
        val m = CaptureOrderMerger(maxWaitUs = 1_000_000)
        val out = ArrayList<EncodedFrame>()
        // Audio arrives ahead of video (lower encoder latency).
        out += m.push(audioConfig(0), 0)
        out += m.push(frame(FrameType.AUDIO, 0), 10)
        out += m.push(frame(FrameType.AUDIO, 21_333), 20)
        out += m.push(frame(FrameType.AUDIO, 42_666), 30)
        out += m.push(frame(FrameType.CONFIG, 0), 40)
        out += m.push(frame(FrameType.KEY, 0), 40)
        out += m.push(frame(FrameType.DELTA, 33_333), 50)
        out += m.push(frame(FrameType.DELTA, 66_666), 60)
        out += m.flush()
        assertEquals(
            listOf(
                "audio_config@0", "config@0", "key@0", "audio@0", "audio@21333", "delta@33333",
                "audio@42666", "delta@66666",
            ),
            out.desc(),
        )
        assertTrue(out.zipWithNext().all { (a, b) -> a.captureTsUs <= b.captureTsUs })
    }

    @Test
    fun `a frame is held until the other lane has passed its timestamp`() {
        val m = CaptureOrderMerger(maxWaitUs = 1_000_000)
        assertTrue(m.push(frame(FrameType.KEY, 100), 0).isEmpty())
        // Audio at 50 must come first; audio at 150 proves nothing earlier is coming.
        assertEquals(listOf("audio@50"), m.push(frame(FrameType.AUDIO, 50), 1).desc())
        assertEquals(listOf("key@100"), m.push(frame(FrameType.AUDIO, 150), 2).desc())
        assertEquals(listOf("audio@150"), m.push(frame(FrameType.DELTA, 200), 3).desc())
    }

    @Test
    fun `a stalled lane does not hold the other one longer than maxWait`() {
        val m = CaptureOrderMerger(maxWaitUs = 200_000)
        assertTrue(m.push(frame(FrameType.KEY, 1_000), 0).isEmpty())
        assertTrue(m.poll(199_999).isEmpty())
        assertEquals(listOf("key@1000"), m.poll(200_000).desc())
        // A late audio frame from before what was released goes straight out.
        assertEquals(listOf("audio@500"), m.push(frame(FrameType.AUDIO, 500), 210_000).desc())
        assertEquals(1, m.lateFrames)
    }

    @Test
    fun `an inactive lane is never waited for`() {
        val m = CaptureOrderMerger()
        m.setActive(CaptureOrderMerger.Lane.AUDIO, false)
        assertEquals(listOf("config@0", "key@0"), (m.push(frame(FrameType.CONFIG, 0), 0) + m.push(frame(FrameType.KEY, 0), 0)).desc())
    }

    @Test
    fun `audio is released at its arrival while the video lane is inactive, and held while it is active`() {
        val m = CaptureOrderMerger(maxWaitUs = 200_000)
        // Video stopped at 1 s (its last frame), the lane still active: audio waits the full 200 ms.
        assertTrue(m.push(frame(FrameType.AUDIO, 1_000_000), 1_030_000).isEmpty())
        assertEquals(listOf("key@1000000", "audio@1000000"), m.push(frame(FrameType.KEY, 1_000_000), 1_060_000).desc())
        assertTrue(m.push(frame(FrameType.AUDIO, 1_100_000), 1_130_000).isEmpty())
        assertTrue(m.poll(1_329_999).isEmpty())
        assertEquals(listOf("audio@1100000"), m.poll(1_330_000).desc())
        // Video known failed (SWIRL-169): every audio frame goes out as it arrives.
        m.setActive(CaptureOrderMerger.Lane.VIDEO, false)
        assertEquals(false, m.isActive(CaptureOrderMerger.Lane.VIDEO))
        for (i in 0 until 50) {
            val ts = 2_000_000L + i * 21_333
            assertEquals(listOf("audio@$ts"), m.push(frame(FrameType.AUDIO, ts), ts + 30_000).desc())
        }
        assertEquals(0, m.lateFrames)
    }

    @Test
    fun `the video lane going inactive releases the audio waiting for it at the next poll`() {
        val m = CaptureOrderMerger(maxWaitUs = 200_000)
        assertTrue(m.push(frame(FrameType.AUDIO, 0), 10_000).isEmpty())
        assertTrue(m.push(frame(FrameType.AUDIO, 21_333), 31_000).isEmpty())
        m.setActive(CaptureOrderMerger.Lane.VIDEO, false)
        assertEquals(listOf("audio@0", "audio@21333"), m.poll(40_000).desc())
    }

    /**
     * A video outage with a restart, as the stream controller plays it (SWIRL-169): video stops,
     * fails 1 s later (lane inactive), and is restarted at 5 s (lane active again first); the new
     * camera's first frame is exposed 300 ms after that. Audio is captured every 21.333 ms and
     * arrives 30 ms after capture, video 60 ms after; the sink's ticker polls every 50 ms.
     */
    @Test
    fun `a restart after a failure keeps capture order with no late frame, and audio is not held while video is failed`() {
        val m = CaptureOrderMerger(maxWaitUs = 200_000)
        val lastOldVideoUs = 2_000_000L
        val failedAtUs = 3_000_000L
        val restartAtUs = 5_000_000L
        val newVideoFromUs = restartAtUs + 300_000
        val endUs = 7_000_000L
        data class Event(val arrivalUs: Long, val frame: EncodedFrame?)
        val events = ArrayList<Event>()
        var ts = 0L
        while (ts < endUs) {
            events += Event(ts + 30_000, frame(FrameType.AUDIO, ts))
            ts += 21_333
        }
        events += Event(60_000, frame(FrameType.CONFIG, 0))
        events += Event(60_000, frame(FrameType.KEY, 0))
        ts = 33_333
        while (ts <= lastOldVideoUs) {
            events += Event(ts + 60_000, frame(FrameType.DELTA, ts))
            ts += 33_333
        }
        events += Event(newVideoFromUs + 60_000, frame(FrameType.CONFIG, newVideoFromUs))
        events += Event(newVideoFromUs + 60_000, frame(FrameType.KEY, newVideoFromUs))
        ts = newVideoFromUs + 33_333
        while (ts < endUs) {
            events += Event(ts + 60_000, frame(FrameType.DELTA, ts))
            ts += 33_333
        }
        for (tick in 0L until endUs + 300_000 step 50_000) events += Event(tick, null)
        events.sortBy { it.arrivalUs }

        val out = ArrayList<EncodedFrame>()
        val releasedAt = HashMap<Long, Long>() // audio capture ts -> release time
        var laneActive = true
        for (e in events) {
            val now = e.arrivalUs
            if (laneActive && now >= failedAtUs && now < restartAtUs) {
                laneActive = false
                m.setActive(CaptureOrderMerger.Lane.VIDEO, false)
                out.addRelease(m.poll(now), now, releasedAt)
            }
            if (!laneActive && now >= restartAtUs) {
                laneActive = true
                m.setActive(CaptureOrderMerger.Lane.VIDEO, true)
            }
            out.addRelease(if (e.frame != null) m.push(e.frame, now) else m.poll(now), now, releasedAt)
        }
        out += m.flush()

        assertEquals(0, m.lateFrames)
        assertTrue("capture order", out.zipWithNext().all { (a, b) -> a.captureTsUs <= b.captureTsUs })
        // While video was failed, audio went out as it arrived (30 ms after capture), not 200 ms later.
        val whileFailed = releasedAt.filterKeys { it + 30_000 in failedAtUs until restartAtUs }
        assertTrue(whileFailed.size > 90)
        assertTrue(whileFailed.entries.all { (capture, released) -> released == capture + 30_000 })
        // Before the failure and right after the restart (the new camera not delivering yet) audio
        // waits its 200 ms, as without SWIRL-169.
        val beforeFailure = releasedAt.filterKeys { it + 30_000 in (failedAtUs - 500_000) until (failedAtUs - 200_000) }
        val afterRestart = releasedAt.filterKeys { it + 30_000 in restartAtUs until (restartAtUs + 100_000) }
        assertTrue(beforeFailure.size > 10 && afterRestart.size > 3)
        assertTrue((beforeFailure + afterRestart).all { (capture, released) -> released - (capture + 30_000) >= 200_000 })
    }

    @Test
    fun `a video frame captured before audio released while the lane was inactive goes out at once, counted late`() {
        val m = CaptureOrderMerger(maxWaitUs = 200_000)
        m.setActive(CaptureOrderMerger.Lane.VIDEO, false)
        assertEquals(listOf("audio@100000"), m.push(frame(FrameType.AUDIO, 100_000), 130_000).desc())
        // A stalled camera that resumed by itself: its frame is older than the released audio.
        assertEquals(listOf("delta@90000"), m.push(frame(FrameType.DELTA, 90_000), 150_000).desc())
        assertEquals(1, m.lateFrames)
    }

    private fun MutableList<EncodedFrame>.addRelease(frames: List<EncodedFrame>, now: Long, releasedAt: MutableMap<Long, Long>) {
        for (f in frames) if (f.type == FrameType.AUDIO) releasedAt[f.captureTsUs] = now
        addAll(frames)
    }

    @Test
    fun `audio config is re-placed in capture order before every video config and after a change`() {
        val m = CaptureOrderMerger(maxWaitUs = 1_000_000)
        val out = ArrayList<EncodedFrame>()
        out += m.push(audioConfig(0), 0)
        out += m.push(frame(FrameType.AUDIO, 0), 0)
        out += m.push(frame(FrameType.CONFIG, 10), 0)
        out += m.push(frame(FrameType.KEY, 10), 0)
        out += m.push(frame(FrameType.AUDIO, 21_333), 0)
        // The fan-out's arrival-order copy of the same config changes nothing.
        out += m.push(audioConfig(2_000_000), 0)
        out += m.push(frame(FrameType.AUDIO, 42_666), 0)
        out += m.push(frame(FrameType.CONFIG, 2_000_000), 0)
        out += m.push(frame(FrameType.KEY, 2_000_000), 0)
        out += m.push(frame(FrameType.DELTA, 2_033_333), 0)
        out += m.push(frame(FrameType.AUDIO, 2_000_001), 0)
        out += m.push(audioConfig(0, byteArrayOf(0x11, 0x88.toByte())), 0) // mono now
        out += m.push(frame(FrameType.AUDIO, 2_010_000), 0)
        out += m.flush()
        assertEquals(
            listOf(
                "audio_config@0", "audio@0", "audio_config@10", "config@10", "key@10", "audio@21333", "audio@42666",
                "audio_config@2000000", "config@2000000", "key@2000000", "audio@2000001", "audio_config@2010000", "audio@2010000",
                "delta@2033333",
            ),
            out.desc(),
        )
    }
}
