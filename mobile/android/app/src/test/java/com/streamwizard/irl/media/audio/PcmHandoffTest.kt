package com.streamwizard.irl.media.audio

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class PcmHandoffTest {

    private fun PcmHandoff.fill(ts: Long, frames: Int = 1024): PcmChunk {
        val c = acquire()!!
        c.frames = frames
        c.captureTsUs = ts
        publish(c)
        return c
    }

    @Test
    fun `chunks are preallocated, reused and handed over oldest first`() {
        val h = PcmHandoff(4, 1024, 2)
        val a = h.fill(100)
        val b = h.fill(200)
        assertEquals(4096, a.capacityBytes)
        assertTrue(a.data.isDirect)
        assertEquals(2, h.queued)
        assertSame(a, h.take())
        h.recycle(a)
        assertSame(b, h.take())
        assertNull(h.take())
        h.recycle(b)
        // Only the four chunks of the pool ever come out.
        val seen = HashSet<PcmChunk>()
        repeat(100) {
            val c = h.fill(it.toLong())
            seen += c
            h.recycle(h.take()!!)
        }
        assertEquals(true, seen.size <= 4)
        assertEquals(0L, h.droppedChunks)
    }

    @Test
    fun `a full pool drops the oldest queued chunk and counts it`() {
        val h = PcmHandoff(4, 1024, 2)
        for (i in 0 until 10) h.fill(i * 1_000L, frames = 1000 + i)
        // 4 chunks, 10 fills: the first 6 were dropped, the newest 4 remain in order.
        assertEquals(6L, h.droppedChunks)
        assertEquals((1000L..1005L).sum(), h.droppedFrames)
        assertEquals(4, h.maxQueued)
        val ts = generateSequence { h.take()?.also { h.recycle(it) }?.captureTsUs }.toList()
        assertEquals(listOf(6_000L, 7_000L, 8_000L, 9_000L), ts)
    }

    @Test
    fun `acquire gives null when every chunk is held, never blocks`() {
        val h = PcmHandoff(3, 1024, 1)
        val held = List(3) { h.acquire() }
        assertTrue(held.all { it != null })
        assertNull(h.acquire())
        h.recycle(held[0]!!)
        assertNotNull(h.acquire())
    }

    @Test
    fun `a stalled consumer never blocks the producer`() {
        val h = PcmHandoff(8, 1024, 2)
        // The consumer takes one chunk and keeps it for 300 ms: the producer keeps going, dropping.
        val consumer = Thread {
            var c = h.take()
            while (c == null) { Thread.sleep(1); c = h.take() }
            Thread.sleep(300)
            h.recycle(c)
        }
        consumer.start()
        h.fill(0)
        var worstNs = 0L
        for (i in 1..2_000) {
            val s = System.nanoTime()
            h.fill(i.toLong())
            worstNs = maxOf(worstNs, System.nanoTime() - s)
        }
        consumer.join()
        assertTrue("producer waited ${worstNs / 1_000} µs", worstNs < 50_000_000)
        assertTrue(h.droppedChunks > 1_900)
    }
}
