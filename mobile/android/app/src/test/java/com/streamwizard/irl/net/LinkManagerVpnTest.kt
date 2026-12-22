package com.streamwizard.irl.net

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-210: a VPN without bypass refuses the link sockets; [LinkManager] says so and recovers. */
class LinkManagerVpnTest {
    /** Planned blocks by delay; [fire] runs the ones planned for [ms]. */
    private val timers = mutableListOf<Pair<Long, () -> Unit>>()
    private val source = FakeNetworkSource()
    private val links = LinkManager(source, executor = { it.run() }, log = {}, schedule = { ms, block ->
        val p = ms to block
        timers += p
        val cancel: () -> Unit = { timers.remove(p) }
        cancel
    })
    private val target = FakeLinkTarget()
    private val endpoints = LinkEndpoints(IngestEndpoint("192.168.1.20", 7000))

    private fun fire(ms: Long) = timers.filter { it.first == ms }.forEach {
        timers.remove(it)
        it.second()
    }

    /** Wi-Fi 100 is the first link; cellular 200 comes after. */
    private fun bothNetworks() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        val first = runBlocking { links.awaitFirstLink(endpoints, timeoutMs = 50) }
        target.start(first)
        links.attach(target, first, endpoints)
        source.available(LinkTransport.CELLULAR, 200)
    }

    @Test
    fun `an add refused by the VPN is flagged, probed without adds, and comes back with a rebind when the VPN goes`() {
        target.addResult = LinkResult.VPN_BLOCKED
        source.refusesBind = setOf(100, 200)
        bothNetworks()
        assertEquals(setOf(0), target.links.keys)
        assertTrue(links.vpnBlocked.value)

        // VPN still there: probed, no new add.
        val calls = target.calls.size
        source.vpnChange!!()
        fire(LinkManager.VPN_SETTLE_MS)
        assertEquals(calls, target.calls.size)
        assertTrue(links.vpnBlocked.value)
        assertEquals(listOf(LinkManager.RECHECK_MS), timers.map { it.first })

        // VPN off (or the app excluded): the periodic check finds it; link 0 gets a bound socket.
        source.refusesBind = emptySet()
        target.addResult = LinkResult.OK
        fire(LinkManager.RECHECK_MS)
        assertEquals(listOf("rebind 0 100", "add 1 cell 200 192.168.1.20"), target.calls.drop(calls))
        assertEquals(setOf(0, 1), target.links.keys)
        assertFalse(links.vpnBlocked.value)
        assertTrue("no re-check without a block", timers.isEmpty())
    }

    @Test
    fun `an add that failed on its own is retried on the same network`() {
        // SWIRL-445: cellular's first add hits a DNS timeout; no new network event follows.
        target.addResult = LinkResult.RESOLVE
        bothNetworks()
        assertEquals(setOf(0), target.links.keys)
        assertEquals(listOf(LinkManager.RETRY_MS), timers.map { it.first })

        // Still failing: the next try backs off.
        fire(LinkManager.RETRY_MS)
        assertEquals(setOf(0), target.links.keys)
        assertEquals(listOf(2 * LinkManager.RETRY_MS), timers.map { it.first })

        target.addResult = LinkResult.OK
        fire(2 * LinkManager.RETRY_MS)
        assertEquals(setOf(0, 1), target.links.keys)
        assertEquals(200L, target.links.getValue(1).networkHandle)
        assertTrue("no retry after a good add", timers.isEmpty())
    }

    @Test
    fun `linkNetworks is unknown while the VPN blocks a link, also after the first link's network is lost`() {
        target.addResult = LinkResult.VPN_BLOCKED
        source.refusesBind = setOf(100, 200)
        bothNetworks()
        assertNull(links.linkNetworks)
        // Wi-Fi off: link 0 stays (the last link) and its unbound socket follows the VPN over cellular.
        source.lost(LinkTransport.WIFI, 100)
        assertFalse("one network left", links.vpnBlocked.value)
        assertNull(links.linkNetworks)
    }

    @Test
    fun `a VPN that starts mid-stream is found by the probe, and its end rebinds every link`() {
        bothNetworks()
        assertEquals(setOf(0, 1), target.links.keys)
        val calls = target.calls.size

        source.refusesBind = setOf(100, 200)
        source.vpnChange!!()
        assertTrue(links.vpnBlocked.value)
        assertEquals(calls, target.calls.size)

        source.refusesBind = emptySet()
        source.vpnChange!!()
        assertFalse(links.vpnBlocked.value)
        assertEquals(listOf("rebind 0 100", "rebind 1 200"), target.calls.drop(calls))
    }

    @Test
    fun `the flag clears when every network is lost, and on stop with its checks cancelled`() {
        target.addResult = LinkResult.VPN_BLOCKED
        source.refusesBind = setOf(200)
        bothNetworks()
        assertTrue(links.vpnBlocked.value)
        source.lost(LinkTransport.CELLULAR, 200)
        source.lost(LinkTransport.WIFI, 100)
        assertFalse(links.vpnBlocked.value)

        source.available(LinkTransport.CELLULAR, 200)
        source.available(LinkTransport.WIFI, 100)
        assertTrue(links.vpnBlocked.value)
        links.stop()
        assertFalse(links.vpnBlocked.value)
        assertTrue(timers.isEmpty())
        assertTrue("the VPN watch is released", "vpn" in source.released)
    }

    @Test
    fun `a VPN callback of an earlier start is dropped`() {
        links.start()
        val stale = source.vpnChange!!
        links.stop()
        bothNetworks()
        val calls = target.calls.size
        source.refusesBind = setOf(200)
        stale()
        assertFalse(links.vpnBlocked.value)
        assertEquals(calls, target.calls.size)
        source.vpnChange!!()
        assertTrue(links.vpnBlocked.value)
    }

    @Test
    fun `one network only - nothing to bond, no note`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        val first = runBlocking { links.awaitFirstLink(endpoints, timeoutMs = 50) }
        target.start(first)
        links.attach(target, first, endpoints)
        source.refusesBind = setOf(100)
        source.vpnChange!!()
        assertFalse(links.vpnBlocked.value)
    }
}
