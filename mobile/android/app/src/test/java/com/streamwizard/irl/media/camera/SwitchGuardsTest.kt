package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.AvFanOut
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwitchGuardsTest {

    private fun frame(type: FrameType, tsUs: Long) =
        EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, tsUs, ByteBuffer.allocateDirect(4))

    private class Collect : EncodedFrameSink {
        val frames = mutableListOf<EncodedFrame>()
        override fun onFrame(frame: EncodedFrame) {
            frames += frame
        }
        fun summary() = frames.map { "${it.type} ${it.captureTsUs / 1_000}" }
    }

    @Test
    fun `keyframe trigger - nothing until armed, then one request at the first new frame`() {
        var now = 5_000_000L
        var requests = 0
        val switched = mutableListOf<Long>()
        val t = SwitchKeyframeTrigger({ requests++ }, { now }, { d, _ -> switched += d })
        t.onCaptureStarted()
        assertEquals(0, requests)
        assertNull(t.lastSwitchUs)

        t.arm(sinceUs = 4_800_000L) // asked 200 ms before the camera started opening
        now = 5_350_000L
        t.onCaptureStarted()
        t.onCaptureStarted()
        assertEquals(1, requests)
        assertEquals(550_000L, t.lastSwitchUs)
        assertEquals(listOf(550_000L), switched)

        t.arm()
        now += 300_000
        t.onCaptureStarted()
        assertEquals(2, requests)
        assertEquals(2, t.switches)
        assertEquals(300_000L, t.lastSwitchUs)
    }

    @Test
    fun `timestamps across a switch stay increasing and audio has no gap`() {
        val out = Collect()
        var keyframeRequests = 0
        val guard = VideoTimestampGuard(out) { keyframeRequests++ }
        // Old camera at 30 fps, audio every 21.333 ms throughout.
        val input = buildList {
            add(frame(FrameType.CONFIG, 0))
            add(frame(FrameType.KEY, 0))
            for (i in 1..9) add(frame(FrameType.DELTA, i * 33_333L))
            // ~500 ms without video while the new camera opens; its first frame is a keyframe.
            add(frame(FrameType.CONFIG, 800_000))
            add(frame(FrameType.KEY, 800_000))
            for (i in 1..5) add(frame(FrameType.DELTA, 800_000 + i * 33_333L))
            for (k in 0 until 50) add(frame(FrameType.AUDIO, k * 21_333L))
        }.sortedBy { it.captureTsUs }
        input.forEach(guard::onFrame)
        assertEquals(input.size, out.frames.size)
        assertEquals(0L, guard.dropped)
        assertEquals(0, keyframeRequests)
        val pictures = out.frames.filter { it.type.isPicture }.map { it.captureTsUs }
        assertTrue(pictures.zipWithNext().all { (a, b) -> b > a })
        val audio = out.frames.filter { it.type == FrameType.AUDIO }.map { it.captureTsUs }
        assertTrue("audio continuous", audio.zipWithNext().all { (a, b) -> b - a == 21_333L })
    }

    @Test
    fun `a camera whose clock is behind is held back until a keyframe after the last picture`() {
        val out = Collect()
        var keyframeRequests = 0
        val guard = VideoTimestampGuard(out) { keyframeRequests++ }
        guard.onFrame(frame(FrameType.CONFIG, 900_000))
        guard.onFrame(frame(FrameType.KEY, 900_000))
        guard.onFrame(frame(FrameType.DELTA, 1_000_000))
        // The new camera starts 100 ms "earlier".
        guard.onFrame(frame(FrameType.CONFIG, 900_000))
        guard.onFrame(frame(FrameType.KEY, 900_000))
        guard.onFrame(frame(FrameType.DELTA, 933_000))
        guard.onFrame(frame(FrameType.AUDIO, 950_000))
        // Past the old camera now, but a delta without its keyframe would not decode.
        guard.onFrame(frame(FrameType.DELTA, 1_033_000))
        guard.onFrame(frame(FrameType.DELTA, 1_066_000))
        assertEquals(1, keyframeRequests)
        guard.onFrame(frame(FrameType.CONFIG, 1_100_000))
        guard.onFrame(frame(FrameType.KEY, 1_100_000))
        guard.onFrame(frame(FrameType.DELTA, 1_133_000))
        // Equal to the last picture: not after it.
        guard.onFrame(frame(FrameType.DELTA, 1_133_000))
        assertEquals(
            listOf("CONFIG 900", "KEY 900", "DELTA 1000", "AUDIO 950", "CONFIG 1100", "KEY 1100", "DELTA 1133"),
            out.summary(),
        )
        assertEquals(6L, guard.dropped)
        assertEquals("one request per gap, then one for the repeated timestamp", 2, keyframeRequests)
    }

    @Test
    fun `new encoder - the switch ends at its first encoded picture and asks for no keyframe`() {
        var now = 10_000_000L
        var requests = 0
        val switched = mutableListOf<Pair<Long, Boolean>>()
        val t = SwitchKeyframeTrigger({ requests++ }, { now }, { d, encoded -> switched += d to encoded })
        // Asked at 10.0 s; the old encoder has stopped when the pipeline arms it.
        t.armForNewEncoder(sinceUs = 10_000_000L)
        now = 10_450_000L
        t.onCaptureStarted() // the new camera's first exposure: not the end of this switch
        t.onFrame(frame(FrameType.AUDIO, 10_440_000))
        t.onFrame(frame(FrameType.AUDIO_CONFIG, 10_440_000))
        t.onFrame(frame(FrameType.CONFIG, 10_430_000))
        assertNull("audio and the parameter sets do not end it", t.lastSwitchUs)
        now = 10_520_000L
        t.onFrame(frame(FrameType.KEY, 10_430_000))
        t.onFrame(frame(FrameType.DELTA, 10_463_000))
        assertEquals(listOf(520_000L to true), switched)
        assertEquals(520_000L, t.lastSwitchUs)
        assertTrue(t.lastSwitchEncoded)
        assertEquals(1, t.switches)
        assertEquals("a new encoder opens with a keyframe of its own", 0, requests)

        // A later reopen without an encoder (preview only) is timed to the exposure again.
        t.arm(sinceUs = now)
        t.onFrame(frame(FrameType.KEY, 10_600_000))
        assertEquals(1, t.switches)
        now += 300_000
        t.onCaptureStarted()
        assertEquals(1, requests)
        assertEquals(300_000L, t.lastSwitchUs)
        assertFalse(t.lastSwitchEncoded)
        assertEquals(listOf(true, false), switched.map { it.second })
    }

    @Test
    fun `new encoder - frames before arming and after disarming end nothing`() {
        var now = 1_000_000L
        val t = SwitchKeyframeTrigger({}, { now })
        t.onFrame(frame(FrameType.KEY, 900_000))
        assertNull(t.lastSwitchUs)
        t.armForNewEncoder(sinceUs = now)
        t.disarm() // a watchdog restart or a new stream replaced the run
        now += 600_000
        t.onFrame(frame(FrameType.KEY, 1_500_000))
        assertNull(t.lastSwitchUs)
        assertEquals(0, t.switches)
    }

    @Test
    fun `a switch to a new encoder through guard and fan-out - CONFIG and keyframe first, audio continuous`() {
        var now = 0L
        val out = Collect()
        val switched = mutableListOf<Long>()
        val trigger = SwitchKeyframeTrigger({}, { now }, { d, _ -> switched += d })
        val fanOut = AvFanOut().apply {
            add(out)
            add(trigger)
        }
        var keyframeRequests = 0
        // One guard per run, kept across the video restart of the switch.
        val guard = VideoTimestampGuard(fanOut) { keyframeRequests++ }
        val audio = (0 until 80).map { frame(FrameType.AUDIO, it * 21_333L) }
        val oldEncoder = buildList {
            add(frame(FrameType.CONFIG, 0))
            add(frame(FrameType.KEY, 0))
            for (i in 1..9) add(frame(FrameType.DELTA, i * 33_333L))
        }
        // Switch asked at 333 ms; the new encoder's first picture is of the new camera at 900 ms.
        val newEncoder = buildList {
            add(frame(FrameType.CONFIG, 900_000))
            add(frame(FrameType.KEY, 900_000))
            for (i in 1..5) add(frame(FrameType.DELTA, 900_000 + i * 33_333L))
        }
        guard.onFrame(frame(FrameType.AUDIO_CONFIG, 0))
        val beforeSwitch = (oldEncoder + audio.filter { it.captureTsUs < 333_000 }).sortedBy { it.captureTsUs }
        beforeSwitch.forEach(guard::onFrame)
        trigger.armForNewEncoder(sinceUs = 333_000)
        val afterSwitch = (newEncoder + audio.filter { it.captureTsUs >= 333_000 }).sortedBy { it.captureTsUs }
        for (f in afterSwitch) {
            now = f.captureTsUs + 40_000 // encoder latency
            guard.onFrame(f)
        }

        assertEquals(0L, guard.dropped)
        assertEquals(0, keyframeRequests)
        val video = out.frames.filter { !it.type.isAudio }
        val firstNew = video.indexOfFirst { it.captureTsUs >= 900_000 }
        assertEquals("the new encoder opens with its parameter sets, then a keyframe", listOf(FrameType.CONFIG, FrameType.KEY), video.drop(firstNew).take(2).map { it.type })
        // The audio config is repeated right before the new video config (a receiver can start there).
        val newConfigAt = out.frames.indexOfFirst { it.type == FrameType.CONFIG && it.captureTsUs == 900_000L }
        assertEquals(FrameType.AUDIO_CONFIG, out.frames[newConfigAt - 1].type)
        val pictures = video.filter { it.type.isPicture }.map { it.captureTsUs }
        assertTrue("video timestamps increase across the switch", pictures.zipWithNext().all { (a, b) -> b > a })
        val audioOut = out.frames.filter { it.type == FrameType.AUDIO }.map { it.captureTsUs }
        assertEquals(audio.size, audioOut.size)
        assertTrue("no audio gap", audioOut.zipWithNext().all { (a, b) -> b - a == 21_333L })
        assertEquals("timed to the first encoded picture of the new camera", listOf(900_000L + 40_000 - 333_000), switched)
    }
}
