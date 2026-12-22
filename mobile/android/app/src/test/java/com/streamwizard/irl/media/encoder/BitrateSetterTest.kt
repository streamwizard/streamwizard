package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.FrameType
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BitrateSetterTest {

    /** The "codec thread": posted tasks run only when the test says so. */
    private val queue = ArrayDeque<Runnable>()
    private val applied = mutableListOf<Int>()
    private val changes = mutableListOf<BitrateSetter.Applied>()
    private var now = 0L
    private var applyOk = true
    private var postOk = true

    private val setter = BitrateSetter(
        initialBps = 2_500_000,
        post = {
            if (postOk) queue.addLast(it)
            postOk
        },
        apply = { applied += it; applyOk },
        clockUs = { now },
        onApplied = { changes += it },
    )

    private fun runCodecThread() {
        while (queue.isNotEmpty()) queue.removeFirst().run()
    }

    @Test
    fun `a value equal to the current one is a no-op`() {
        setter.set(2_500_000)
        assertTrue(queue.isEmpty())
        setter.set(3_000_000)
        runCodecThread()
        setter.set(3_000_000)
        assertTrue(queue.isEmpty())
        assertEquals(listOf(3_000_000), applied)
        assertEquals(3_000_000, setter.appliedBps)
    }

    @Test
    fun `ten changes before the codec thread runs coalesce to the newest in one task`() {
        now = 1_000
        for (i in 1..10) {
            setter.set(2_000_000 + i * 100_000)
            now += 100_000
        }
        assertEquals("one task, not ten", 1, queue.size)
        assertEquals(3_000_000, setter.requestedBps)
        assertEquals(2_500_000, setter.appliedBps)
        runCodecThread()
        assertEquals(listOf(3_000_000), applied)
        val a = changes.single()
        assertEquals(2_500_000, a.fromBps)
        assertEquals(3_000_000, a.toBps)
        assertEquals("asked at the first of the burst", 1_000L, a.requestedAtUs)
        assertEquals(1_001_000L, a.appliedAtUs)
        assertEquals(9, a.coalesced)
        assertEquals(9L, setter.coalescedTotal)
    }

    @Test
    fun `asking for a value and then for the current one again applies nothing`() {
        setter.set(1_000_000)
        setter.set(2_500_000)
        runCodecThread()
        assertTrue(applied.isEmpty())
        assertEquals(2_500_000, setter.appliedBps)
    }

    @Test
    fun `a change asked while the task runs gets its own task`() {
        // The task has taken 3 Mbit/s; before it applies, the current value is asked for again.
        val s = BitrateSetter(
            initialBps = 2_500_000,
            post = { queue.addLast(it); true },
            apply = { bps ->
                if (bps == 3_000_000) setterRef!!.set(2_500_000)
                applied += bps
                true
            },
            clockUs = { now },
        )
        setterRef = s
        s.set(3_000_000)
        runCodecThread()
        assertEquals(listOf(3_000_000, 2_500_000), applied)
        assertEquals(2_500_000, s.appliedBps)
    }

    private var setterRef: BitrateSetter? = null

    @Test
    fun `a failed setParameters keeps the old value and the next change still goes out`() {
        applyOk = false
        setter.set(3_000_000)
        runCodecThread()
        assertEquals(2_500_000, setter.appliedBps)
        assertTrue(changes.isEmpty())
        applyOk = true
        setter.set(4_000_000)
        runCodecThread()
        assertEquals(4_000_000, setter.appliedBps)
    }

    @Test
    fun `a failed setParameters is tried again when the same value is asked for`() {
        applyOk = false
        setter.set(3_000_000)
        runCodecThread()
        assertEquals(2_500_000, setter.requestedBps)
        applyOk = true
        setter.set(3_000_000)
        runCodecThread()
        assertEquals(listOf(3_000_000, 3_000_000), applied)
        assertEquals(3_000_000, setter.appliedBps)
    }

    @Test
    fun `a stopped codec thread drops the change`() {
        postOk = false
        setter.set(3_000_000)
        assertEquals(2_500_000, setter.requestedBps)
        postOk = true
        setter.set(3_000_000)
        runCodecThread()
        assertEquals(listOf(3_000_000), applied)
    }

    @Test
    fun `rapid changes from another thread never queue more than one task`() {
        val codec = Executors.newSingleThreadExecutor()
        val outstanding = AtomicInteger()
        val maxOutstanding = AtomicInteger()
        val s = BitrateSetter(
            initialBps = 1,
            post = { r ->
                maxOutstanding.accumulateAndGet(outstanding.incrementAndGet(), ::maxOf)
                codec.execute {
                    outstanding.decrementAndGet()
                    r.run()
                }
                true
            },
            apply = { true },
            clockUs = { 0 },
        )
        for (i in 2..10_000) s.set(i)
        val done = CountDownLatch(1)
        codec.execute { done.countDown() }
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertEquals(10_000, s.appliedBps)
        assertEquals("never more than one task waiting", 1, maxOutstanding.get())
        codec.shutdown()
    }

    @Test
    fun `info level for changes of 10 percent or more, else at most once a second`() {
        assertTrue("first ever", bitrateChangeIsInfo(2_500_000, 2_510_000, 0, null))
        assertTrue("cut", bitrateChangeIsInfo(6_000_000, 3_000_000, 100, 50))
        assertTrue("raise of 10 %", bitrateChangeIsInfo(2_000_000, 2_200_000, 100, 50))
        assertFalse("small step", bitrateChangeIsInfo(2_000_000, 2_080_000, 100_000, 50))
        assertTrue("small step a second later", bitrateChangeIsInfo(2_000_000, 2_080_000, 1_000_050, 50))
    }
}

class BitrateReactionTest {

    /** 30 fps delta frames of [bytes] each, from [fromUs]; returns the first log line. */
    private fun BitrateReaction.feed(fromUs: Long, frames: Int, bytes: (Int) -> Int): Pair<Int, String>? {
        for (i in 0 until frames) {
            val ts = fromUs + i * 33_333L
            val type = if (i % 60 == 0) FrameType.KEY else FrameType.DELTA
            onFrame(type, ts, bytes(i))?.let { return i to it }
        }
        return null
    }

    @Test
    fun `a cut is measured from the change to the first window at the target`() {
        val r = BitrateReaction()
        r.arm(6_000_000, 3_000_000, atUs = 1_000_000)
        // 6 Mbit/s at 30 fps is 25 kB a frame; the encoder follows after 200 ms (6 frames).
        val got = r.feed(1_000_000, 60) { i -> if (i < 6) 25_000 else 12_500 }
        assertNotNull(got)
        val line = got!!.second
        // The first frame of the first window at the target is frame 6: 6 × 33.3 ms.
        assertTrue(line, line.startsWith("bitrate reaction 6000000 -> 3000000 bps: 199 ms"))
        assertTrue(line, line.contains("change at capture clock 1000000 us"))
        // Once only.
        assertNull(r.onFrame(FrameType.DELTA, 3_000_000, 12_500))
    }

    @Test
    fun `a raise, frames from before the change, and keyframes are handled`() {
        val r = BitrateReaction()
        r.arm(2_000_000, 4_000_000, atUs = 500_000)
        assertNull("captured before the change", r.onFrame(FrameType.DELTA, 400_000, 50_000))
        assertNull("keyframes skipped", r.onFrame(FrameType.KEY, 500_000, 500_000))
        // 1 then 4 Mbit/s from frame 3 on.
        val got = r.feed(500_000, 60) { i -> if (i < 3) 4_000 else 16_666 }
        assertTrue(got!!.second, got.second.contains("2000000 -> 4000000 bps: 99 ms"))
    }

    @Test
    fun `gives up after the timeout`() {
        val r = BitrateReaction(timeoutUs = 1_000_000)
        r.arm(6_000_000, 1_000_000, atUs = 0)
        val got = r.feed(0, 100) { 25_000 }
        assertTrue(got!!.second, got.second.contains("not within 20 % after 1000 ms"))
        assertNull("not armed", BitrateReaction().onFrame(FrameType.DELTA, 0, 1))
    }
}
