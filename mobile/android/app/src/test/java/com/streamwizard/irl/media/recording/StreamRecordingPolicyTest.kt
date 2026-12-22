package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.recording.StreamRecordingPolicy.StartDecision
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.TimeZone

class StreamRecordingPolicyTest {
    private val policy = StreamRecordingPolicy()

    @Test
    fun `a minute at 6 Mbit per s is about 90 MB because every frame is written twice`() {
        assertEquals(90_000_000L, policy.bytesPerMinute(6_000_000, 0))
        assertEquals(91_920_000L, policy.bytesPerMinute(6_000_000, 128_000))
        assertEquals(0L, policy.bytesPerMinute(-5, -1))
    }

    @Test
    fun `starting needs ten minutes at the maximum bitrate plus the reserve`() {
        val needed = policy.neededToStart(6_000_000, 128_000)
        assertEquals(10 * 91_920_000L + 1_000_000_000L, needed)
        assertEquals(StartDecision.Record(needed, needed), policy.decideStart(true, needed, 6_000_000, 128_000))
        val short = policy.decideStart(true, needed - 1, 6_000_000, 128_000)
        assertTrue(short is StartDecision.NotEnoughSpace)
        short as StartDecision.NotEnoughSpace
        assertEquals(needed, short.neededBytes)
        assertEquals("Not recording on the phone: 1.9 GB free, needs 1.9 GB (10 min at 6.1 Mbit/s plus 1.0 GB reserve)", short.note)
    }

    @Test
    fun `a higher maximum bitrate needs more space`() {
        val free = policy.neededToStart(6_000_000, 128_000)
        assertTrue(policy.decideStart(true, free, 6_000_000, 128_000) is StartDecision.Record)
        assertTrue(policy.decideStart(true, free, 8_000_000, 128_000) is StartDecision.NotEnoughSpace)
    }

    @Test
    fun `switch off means no recording and no note, whatever the space`() {
        assertEquals(StartDecision.Off, policy.decideStart(false, Long.MAX_VALUE, 6_000_000, 128_000))
        assertEquals(StartDecision.Off, policy.decideStart(false, 0, 6_000_000, 128_000))
    }

    @Test
    fun `during a recording it ends under the reserve, looked at every few MB`() {
        assertFalse(policy.spaceTooLow(StreamRecordingPolicy.RESERVE_BYTES))
        assertTrue(policy.spaceTooLow(StreamRecordingPolicy.RESERVE_BYTES - 1))
        assertFalse(policy.spaceCheckDue(StreamRecordingPolicy.SPACE_CHECK_EVERY_BYTES - 1))
        assertTrue(policy.spaceCheckDue(StreamRecordingPolicy.SPACE_CHECK_EVERY_BYTES))
    }

    @Test
    fun `the queue takes frames up to its byte and frame bounds, never waits`() {
        val p = StreamRecordingPolicy(maxPendingBytes = 1_000, maxPendingFrames = 3)
        assertTrue(p.admit(0, 0, 10))
        assertTrue(p.admit(990, 2, 10))
        assertFalse(p.admit(991, 2, 10))
        assertFalse(p.admit(0, 3, 1))
    }

    @Test
    fun `an empty queue takes even a frame bigger than the bound`() {
        val p = StreamRecordingPolicy(maxPendingBytes = 1_000)
        assertTrue(p.admit(0, 0, 5_000))
        assertFalse(p.admit(1, 1, 5_000))
    }

    @Test
    fun `a video restart continues in a new part unless the recording ended on its own`() {
        assertTrue(policy.continuesAfterVideoRestart(null))
        StreamRecordingPolicy.EndReason.entries.forEach { assertFalse(policy.continuesAfterVideoRestart(it)) }
        assertNull(StreamRecordingPolicy.partDirName(1))
        assertEquals("part-2", StreamRecordingPolicy.partDirName(2))
    }

    @Test
    fun `the directory is the local start time, made unique, with nothing else in it`() {
        val utc = TimeZone.getTimeZone("UTC")
        // 2026-11-26 01:12:49 UTC
        val ms = 1_795_655_569_000L
        assertEquals("20261126-011249", StreamRecordingPolicy.dirName(ms, utc))
        val taken = setOf("20261126-011249", "20261126-011249-2")
        assertEquals("20261126-011249-3", StreamRecordingPolicy.dirName(ms, utc) { it in taken })
    }

    @Test
    fun `the early end note says why and that the stream goes on`() {
        assertEquals(
            "Phone recording ended early: the disk did not keep up (write queue full); the stream goes on",
            policy.endedNote(StreamRecordingPolicy.EndReason.QUEUE_FULL),
        )
    }
}
