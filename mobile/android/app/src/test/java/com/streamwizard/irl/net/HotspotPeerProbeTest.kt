package com.streamwizard.irl.net

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HotspotPeerProbeTest {
    private class FakeLink : PeerLink {
        var open = false
        var wifi = true
        var generation = 1
        var answer: PeerRadio? = null
        var asks = 0
        override fun open() { open = true }
        override fun close() { open = false }
        override fun gateway() = if (wifi) generation else null
        override fun ask(generation: Int): PeerRadio? { asks++; return answer.takeIf { generation == this.generation } }
    }

    private val b = PeerRadio("Vodafone", 3)
    private val a = PeerRadio("KPN", 2)

    @Test
    fun `peer stays through two misses, clears on the third, and at once without wifi`() = runTest {
        val link = FakeLink().apply { answer = b }
        val probe = HotspotPeerProbe(link, { a }, StandardTestDispatcher(testScheduler), intervalMs = 2_000)
        val job = launch { probe.run() }
        runCurrent()
        assertTrue(link.open)
        assertEquals(RadioReport(b, a), probe.report.value)

        link.answer = null
        advanceTimeBy(2_001) // miss 1
        advanceTimeBy(2_000) // miss 2
        assertEquals(b, probe.report.value.peer)
        advanceTimeBy(2_000) // miss 3
        assertNull(probe.report.value.peer)
        assertEquals(a, probe.report.value.own)

        link.answer = b
        advanceTimeBy(2_000)
        assertEquals(b, probe.report.value.peer)
        link.wifi = false
        val asks = link.asks
        advanceTimeBy(2_000)
        assertNull(probe.report.value.peer)
        assertEquals("no query without wifi", asks, link.asks)

        job.cancel()
        runCurrent()
        assertFalse(link.open)
        assertEquals(RadioReport(), probe.report.value)
    }

    @Test
    fun `misses reset after an answer`() = runTest {
        val link = FakeLink().apply { answer = b }
        val probe = HotspotPeerProbe(link, { null }, StandardTestDispatcher(testScheduler), intervalMs = 2_000)
        val job = launch { probe.run() }
        runCurrent()
        link.answer = null
        advanceTimeBy(4_001) // 2 misses
        link.answer = b
        advanceTimeBy(2_000)
        link.answer = null
        advanceTimeBy(4_000) // 2 more misses: still there
        assertEquals(b, probe.report.value.peer)
        assertNull(probe.report.value.own)
        job.cancel()
    }

    @Test
    fun `a new gateway drops the old peer at once`() = runTest {
        val link = FakeLink().apply { answer = b }
        val probe = HotspotPeerProbe(link, { null }, StandardTestDispatcher(testScheduler), intervalMs = 2_000)
        val job = launch { probe.run() }
        runCurrent()
        assertEquals(b, probe.report.value.peer)
        // Another Wi-Fi whose gateway does not answer: no 3-miss grace for the old peer.
        link.generation = 2
        link.answer = null
        advanceTimeBy(2_001)
        assertNull(probe.report.value.peer)
        // A new gateway that answers shows at once.
        link.generation = 3
        link.answer = a
        advanceTimeBy(2_000)
        assertEquals(a, probe.report.value.peer)
        job.cancel()
    }
}
