package com.streamwizard.irl.net

import com.streamwizard.irl.net.CellularOnDemandRule.Companion.MAX_HOLD_MS
import com.streamwizard.irl.net.CellularOnDemandRule.Companion.REFLAP_WINDOW_MS
import com.streamwizard.irl.net.CellularOnDemandRule.Companion.RELEASE_AFTER_HEALTHY_MS
import com.streamwizard.irl.net.CellularOnDemandRule.Companion.START_WAIT_MS
import com.streamwizard.irl.net.CellularOnDemandRule.Decision
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-477: when cellular on demand requests and releases mobile data. */
class CellularOnDemandRuleTest {
    private val rule = CellularOnDemandRule(startMs = 0)

    private fun healthy(t: Long) = rule.decide(t, wifiPresent = true, alive = true, lossPermille = 0)

    @Test
    fun `no request while wifi is healthy`() {
        for (t in 0L..120_000L step 500) assertEquals(Decision.None, healthy(t))
        assertFalse(rule.requested)
        // Loss between the two levels: nothing either way.
        assertEquals(Decision.None, rule.decide(121_000, true, true, 49))
    }

    @Test
    fun `no wifi at the start - request only after the start wait`() {
        assertEquals(Decision.None, rule.decide(0, false, null, 0))
        assertEquals(Decision.None, rule.decide(START_WAIT_MS - 1, false, null, 0))
        assertEquals(Decision.Request("no wifi"), rule.decide(START_WAIT_MS, false, null, 0))
        assertEquals(Decision.None, rule.decide(START_WAIT_MS + 500, false, null, 0)) // once
    }

    @Test
    fun `wifi lost - request at once, also inside the start wait`() {
        assertEquals(Decision.None, rule.decide(100, true, null, 0))
        assertEquals(Decision.Request("wifi lost"), rule.decide(200, false, null, 0))
        assertTrue(rule.requested)
    }

    @Test
    fun `wifi dead - request, a new link gets the start wait to come alive`() {
        assertEquals(Decision.None, rule.decide(10_000, true, false, 0))
        assertEquals(Decision.None, rule.decide(10_000 + START_WAIT_MS - 1, true, false, 0))
        assertEquals(Decision.Request("wifi dead"), rule.decide(10_000 + START_WAIT_MS, true, false, 0))

        val r = CellularOnDemandRule(0)
        assertEquals(Decision.None, r.decide(500, true, true, 0))
        assertEquals(Decision.Request("wifi dead"), r.decide(1_000, true, false, 0)) // was alive: at once
    }

    @Test
    fun `wifi loss at the request level - request`() {
        assertEquals(Decision.None, rule.decide(1_000, true, true, 49))
        assertEquals(Decision.Request("wifi loss 50permille"), rule.decide(1_500, true, true, 50))
    }

    @Test
    fun `release only after 30 s healthy without a break`() {
        rule.decide(0, true, true, 0)
        assertEquals(Decision.Request("wifi lost"), rule.decide(1_000, false, null, 0))
        val back = 2_000L
        for (t in back until back + RELEASE_AFTER_HEALTHY_MS step 500) assertEquals(Decision.None, healthy(t))
        assertEquals(Decision.Release, healthy(back + RELEASE_AFTER_HEALTHY_MS))
        assertFalse(rule.requested)
        assertEquals(Decision.None, healthy(back + RELEASE_AFTER_HEALTHY_MS + 500))
    }

    @Test
    fun `no flapping when loss toggles - each bad sample restarts the healthy time`() {
        assertEquals(Decision.Request("wifi loss 60permille"), rule.decide(0, true, true, 60))
        var t = 500L
        repeat(200) { i ->
            // 5 and 60 permille in turn: never a second request, never a release.
            assertEquals(Decision.None, rule.decide(t, true, true, if (i % 2 == 0) 5 else 60))
            t += 500
        }
        // Loss under the request level but at or over the release level: still not healthy.
        for (i in 0..80) assertEquals(Decision.None, rule.decide(t + i * 500L, true, true, 10))
        assertTrue(rule.requested)
    }

    @Test
    fun `refused - the next look with a reason asks again`() {
        assertEquals(Decision.Request("wifi loss 50permille"), rule.decide(0, true, true, 50))
        rule.refused()
        assertFalse(rule.requested)
        assertEquals(Decision.Request("wifi loss 50permille"), rule.decide(500, true, true, 50))
    }

    /** Healthy from [from] until the release; returns the release time. */
    private fun releaseFrom(from: Long): Long {
        var t = from
        while (healthy(t) != Decision.Release) {
            t += 500
            check(t - from <= MAX_HOLD_MS + 1_000) { "no release" }
        }
        return t
    }

    @Test
    fun `a loss request soon after a release doubles the hold, up to the cap`() {
        rule.decide(0, true, true, 60)
        var t = 500L
        for (expected in listOf(30_000L, 60_000L, 120_000L, 240_000L, MAX_HOLD_MS, MAX_HOLD_MS)) {
            assertEquals(expected, rule.holdMs)
            val released = releaseFrom(t)
            assertEquals(expected, released - t)
            t = released + 1_000
            assertEquals(Decision.Request("wifi loss 60permille"), rule.decide(t, true, true, 60))
            t += 500
        }
    }

    @Test
    fun `the hold stays when the next request is late or not about loss`() {
        rule.decide(0, true, true, 60)
        var t = releaseFrom(500) + REFLAP_WINDOW_MS + 1
        assertEquals(Decision.Request("wifi loss 60permille"), rule.decide(t, true, true, 60))
        assertEquals(RELEASE_AFTER_HEALTHY_MS, rule.holdMs)
        t = releaseFrom(t + 500) + 1_000
        assertEquals(Decision.Request("wifi lost"), rule.decide(t, false, null, 0))
        assertEquals(RELEASE_AFTER_HEALTHY_MS, rule.holdMs)
        // A new stream starts at the base hold.
        assertEquals(RELEASE_AFTER_HEALTHY_MS, CellularOnDemandRule(0).holdMs)
    }
}

/** SWIRL-477 in [LinkManager]: cellular is requested and released by need when the switch is on. */
class LinkManagerCellularOnDemandTest {
    private val source = FakeNetworkSource()
    private val logs = CopyOnWriteArrayList<String>()
    private val timers = mutableListOf<Pair<Long, () -> Unit>>()
    private var now = 0L
    private val links = LinkManager(
        source,
        executor = { it.run() },
        log = { logs += it },
        schedule = { ms, block -> timers += ms to block; {} },
        cellularOnDemand = { true },
        clockMs = { now },
    )
    private val target = FakeLinkTarget()
    private val endpoints = LinkEndpoints(IngestEndpoint("192.168.1.20", 7000))

    private fun wifiStats(alive: Boolean, loss: Long) =
        SenderLinkStats(0, LinkKind.WIFI, alive, true, 0, 0, 0, 0, 0, 0, 0, loss, 0, 0, 0, 0, 0, 0, 0, 0, 0)

    private fun attached() {
        val first = runBlocking { links.awaitFirstLink(endpoints, timeoutMs = 50) }
        target.start(first)
        links.attach(target, first, endpoints)
    }

    @Test
    fun `cellular waits for a need, comes on wifi loss, goes after 30 s healthy`() {
        links.start()
        assertFalse(LinkTransport.CELLULAR in source.requests)
        source.available(LinkTransport.WIFI, 100)
        attached()
        now = 1_000
        links.onLinkStats(listOf(wifiStats(true, 0)))
        assertFalse(LinkTransport.CELLULAR in source.requests)

        now = 2_000
        links.onLinkStats(listOf(wifiStats(true, 80)))
        assertTrue(LinkTransport.CELLULAR in source.requests)
        assertTrue("cellular on demand: requested (wifi loss 80permille)" in logs)
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(setOf(0, 1), target.links.keys)

        now = 3_000
        links.onLinkStats(listOf(wifiStats(true, 0)))
        now = 3_000 + RELEASE_AFTER_HEALTHY_MS
        links.onLinkStats(listOf(wifiStats(true, 0)))
        assertTrue("cellular on demand: released" in logs)
        assertTrue(LinkTransport.CELLULAR in source.released)
        assertEquals(setOf(0), target.links.keys)
        assertNull(links.networks.value[LinkTransport.CELLULAR])
    }

    @Test
    fun `a refused request is asked again at the next look`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        source.refuse = setOf(LinkTransport.CELLULAR)
        links.onLinkStats(listOf(wifiStats(true, 80)))
        assertFalse(LinkTransport.CELLULAR in source.requests)
        source.refuse = emptySet()
        now = 500
        links.onLinkStats(listOf(wifiStats(true, 80)))
        assertTrue(LinkTransport.CELLULAR in source.requests)
    }

    @Test
    fun `a cellular event that arrives after the release does not add the link again`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        links.onLinkStats(listOf(wifiStats(true, 80)))
        val late = source.requests.getValue(LinkTransport.CELLULAR)
        source.available(LinkTransport.CELLULAR, 200)
        now = 1_000
        links.onLinkStats(listOf(wifiStats(true, 0)))
        now = 1_000 + RELEASE_AFTER_HEALTHY_MS
        links.onLinkStats(listOf(wifiStats(true, 0)))
        assertEquals(setOf(0), target.links.keys)

        late.onAvailable(201)
        assertNull(links.networks.value[LinkTransport.CELLULAR])
        assertEquals(setOf(0), target.links.keys)
    }

    @Test
    fun `no wifi when the first link is picked - cellular is requested at once`() {
        links.start()
        runBlocking { links.awaitFirstLink(endpoints, timeoutMs = 20) }
        assertTrue(LinkTransport.CELLULAR in source.requests)
        assertTrue("cellular on demand: requested (no wifi at the first link)" in logs)
    }

    @Test
    fun `no wifi within the start wait - cellular is requested by the timer`() {
        links.start()
        val (ms, block) = timers.single()
        assertEquals(START_WAIT_MS, ms)
        now = START_WAIT_MS
        block()
        assertTrue(LinkTransport.CELLULAR in source.requests)
        assertTrue("cellular on demand: requested (no wifi)" in logs)
    }

    @Test
    fun `wifi lost - cellular requested at once, stop releases it`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        source.lost(LinkTransport.WIFI, 100)
        assertTrue(LinkTransport.CELLULAR in source.requests)
        links.stop()
        assertTrue(LinkTransport.CELLULAR in source.released)
        assertTrue(source.requests.isEmpty())
    }

    @Test
    fun `switch off - every transport requested at start, as before`() {
        val off = LinkManager(source, executor = { it.run() }, log = {}, schedule = { ms, block -> timers += ms to block; {} }, cellularOnDemand = { false })
        off.start()
        assertEquals(LinkTransport.entries.toSet(), source.requests.keys)
        assertTrue(timers.isEmpty())
    }
}

class SenderStatsStandbyTest {
    @Test
    fun `standby counters read at their Rust indices`() {
        val s = SenderStats.from(LongArray(SenderStats.IDX_STANDBY_DORMANT + 1) { it.toLong() })!!
        assertEquals(SenderStats.IDX_STANDBY_WAKES.toLong(), s.standbyWakes)
        assertEquals(SenderStats.IDX_STANDBY_DORMANT.toLong(), s.standbyDormant)
    }
}
