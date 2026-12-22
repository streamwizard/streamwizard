package com.streamwizard.irl.net

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A ConnectivityManager stand-in: the test fires the network events by hand. */
class FakeNetworkSource : NetworkSource {
    val requests = mutableMapOf<LinkTransport, NetworkEvents>()
    val released = mutableListOf<Any>()
    var refuse = emptySet<LinkTransport>()
    var default: LinkTransport? = LinkTransport.WIFI

    override fun request(transport: LinkTransport, events: NetworkEvents): Any? {
        if (transport in refuse) return null
        requests[transport] = events
        return transport
    }

    override fun release(token: Any) {
        released += token
        requests.remove(token)
    }

    override fun defaultTransport(): LinkTransport? = default

    var vpnChange: (() -> Unit)? = null

    override fun watchVpn(onChange: () -> Unit): Any {
        vpnChange = onChange
        return "vpn"
    }

    /** Network handles a VPN refuses a socket on ([canBind] false). */
    var refusesBind = emptySet<Long>()

    override fun canBind(handle: Long): Boolean = handle !in refusesBind

    /** [via]'s answer per transport (the relay phone's address, SWIRL-72); the ingests it was asked for. */
    var vias = emptyMap<LinkTransport, IngestEndpoint>()
    val viaIngests = mutableListOf<IngestEndpoint>()

    override fun via(transport: LinkTransport, ingest: IngestEndpoint): IngestEndpoint? = vias[transport]?.also { viaIngests += ingest }

    fun available(t: LinkTransport, handle: Long) = requests.getValue(t).onAvailable(handle)

    fun lost(t: LinkTransport, handle: Long) = requests.getValue(t).onLost(handle)
}

/** A sender's link calls, recorded; behaves like the native side (the last link stays). */
class FakeLinkTarget : LinkTarget {
    val calls = CopyOnWriteArrayList<String>()
    val links = mutableMapOf<Int, LinkSpec>()
    var addResult = LinkResult.OK

    fun start(first: LinkSpec) {
        links[first.linkId] = first
    }

    override fun addLink(spec: LinkSpec): Int {
        calls += "add ${spec.linkId} ${spec.kind.label} ${spec.networkHandle} ${spec.endpoint.host}"
        if (spec.linkId in links) return LinkResult.EXISTS
        if (addResult == LinkResult.OK) links[spec.linkId] = spec
        return addResult
    }

    override fun removeLink(linkId: Int): Boolean {
        calls += "remove $linkId"
        if (links.size < 2 || linkId !in links) return false
        links.remove(linkId)
        return true
    }

    override fun rebindLink(linkId: Int, networkHandle: Long): Boolean {
        calls += "rebind $linkId $networkHandle"
        val l = links[linkId] ?: return false
        links[linkId] = l.copy(networkHandle = networkHandle)
        return true
    }

    override fun setLinkShares(shares: Map<Int, Int>): Boolean {
        calls += "shares ${shares.toSortedMap()}"
        return true
    }

    override fun setLinkLimits(limits: Map<Int, Int>, whenAlone: WhenAlone): Boolean {
        calls += "limits ${limits.toSortedMap()} $whenAlone"
        return true
    }
}

class LinkManagerTest {
    private val source = FakeNetworkSource()
    private val logs = CopyOnWriteArrayList<String>()
    private val links = LinkManager(source, executor = { it.run() }, log = { logs += it }, cellularOnDemand = { false })
    private val target = FakeLinkTarget()
    private val lan = IngestEndpoint("192.168.1.20", 7000)
    private val public = IngestEndpoint("ingest.example", 7000)
    private val endpoints = LinkEndpoints(lan)

    /** Starts the manager and a sender on its first link. */
    private fun attached(ep: LinkEndpoints = endpoints): LinkSpec {
        val first = runBlocking { links.awaitFirstLink(ep, timeoutMs = 50) }
        target.start(first)
        links.attach(target, first, ep)
        return first
    }

    @Test
    fun `requests every transport of the policy and releases them on stop`() {
        links.start()
        assertEquals(LinkTransport.entries.toSet(), source.requests.keys)
        links.start() // idempotent
        links.stop()
        assertEquals(5, source.released.size) // the four requests and the VPN watch
        assertTrue(source.requests.isEmpty())

        val wifiOnly = LinkManager(source, policy = { setOf(LinkTransport.WIFI) }, executor = { it.run() }, log = {}, cellularOnDemand = { false })
        wifiOnly.start()
        assertEquals(setOf(LinkTransport.WIFI), source.requests.keys)
    }

    @Test
    fun `wifi first, cellular added later with stable ids`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        val first = attached()
        assertEquals(LinkSpec(0, LinkKind.WIFI, 100, lan), first)
        assertEquals(emptyList<String>(), target.calls)

        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(listOf("add 1 cell 200 192.168.1.20"), target.calls)
        assertEquals(setOf(0, 1), target.links.keys)

        // Capability updates of the same network change nothing.
        source.available(LinkTransport.CELLULAR, 200)
        source.available(LinkTransport.WIFI, 100)
        assertEquals(1, target.calls.size)
    }

    @Test
    fun `wifi lost - its link is removed and the stream goes on over cellular, wifi back is added again`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        source.available(LinkTransport.CELLULAR, 200)
        attached()
        assertEquals(listOf("add 1 cell 200 192.168.1.20"), target.calls)

        source.lost(LinkTransport.WIFI, 100)
        assertEquals("remove 0", target.calls.last())
        assertEquals(setOf(1), target.links.keys)

        source.available(LinkTransport.WIFI, 101)
        assertEquals("add 0 wifi 101 192.168.1.20", target.calls.last())
        assertEquals(setOf(0, 1), target.links.keys)
    }

    @Test
    fun `a new network object for the same transport rebinds the link, a stale loss is ignored`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        source.available(LinkTransport.CELLULAR, 200)
        attached()
        target.calls.clear()

        source.available(LinkTransport.WIFI, 150) // another access point, before the old one is lost
        assertEquals(listOf("rebind 0 150"), target.calls)
        source.lost(LinkTransport.WIFI, 100) // the old network: not ours any more
        assertEquals(listOf("rebind 0 150"), target.calls)
        assertEquals(150L, target.links.getValue(0).networkHandle)
    }

    @Test
    fun `the last link stays when every network is lost, and is rebound when one comes back`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        source.lost(LinkTransport.WIFI, 100)
        assertEquals(emptyList<String>(), target.calls)
        assertEquals(setOf(0), target.links.keys)

        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(listOf("add 1 cell 200 192.168.1.20", "remove 0"), target.calls)
        assertEquals(setOf(1), target.links.keys)
    }

    @Test
    fun `cellular only at start - the stream starts on cellular and gains wifi`() {
        links.start()
        source.available(LinkTransport.CELLULAR, 200)
        val first = attached()
        assertEquals(LinkSpec(1, LinkKind.CELLULAR, 200, lan), first)
        source.available(LinkTransport.WIFI, 100)
        assertEquals(listOf("add 0 wifi 100 192.168.1.20"), target.calls)
    }

    @Test
    fun `no network in time - one unbound link of the default transport, rebound once its network comes`() {
        links.start()
        source.default = LinkTransport.CELLULAR
        val first = attached()
        assertEquals(LinkSpec(1, LinkKind.CELLULAR, 0, lan), first)
        assertTrue(logs.any { it.contains("unbound") })

        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(listOf("rebind 1 200"), target.calls)
        source.available(LinkTransport.WIFI, 100)
        assertEquals("add 0 wifi 100 192.168.1.20", target.calls.last())
    }

    @Test
    fun `requests refused - one unbound link at once, as before`() {
        source.refuse = LinkTransport.entries.toSet()
        source.default = null
        links.start()
        val started = System.nanoTime()
        val first = runBlocking { links.awaitFirstLink(endpoints) }
        assertTrue("no wait without requests", System.nanoTime() - started < 1_000_000_000L)
        assertEquals(LinkSpec(0, LinkKind.WIFI, 0, lan), first)
    }

    @Test
    fun `linkNetworks maps each network there now to its link id, unknown without requests`() {
        assertNull("not started", links.linkNetworks)
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(setOf(0, 1), links.linkNetworks)
        source.lost(LinkTransport.WIFI, 100)
        assertEquals(setOf(1), links.linkNetworks)
        links.stop()
        assertNull(links.linkNetworks)
    }

    @Test
    fun `linkNetworks is unknown while the first link is unbound`() {
        links.start()
        attached() // no network in time
        source.available(LinkTransport.CELLULAR, 200)
        assertNull(links.linkNetworks)
        links.stop()
        links.start()
        assertEquals(emptySet<Int>(), links.linkNetworks)
    }

    @Test
    fun `the cellular override applies to the cellular link only`() {
        val ep = LinkEndpoints(lan, cellular = public)
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached(ep)
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(listOf("add 1 cell 200 ingest.example"), target.calls)
        assertEquals(public, target.links.getValue(1).endpoint)
        assertEquals(lan, target.links.getValue(0).endpoint)
        // Never in a log line.
        assertFalse(logs.any { it.contains("ingest.example") || it.contains("192.168.1.20") })
        assertFalse(ep.toString().contains("ingest.example"))
        assertFalse(target.links.getValue(1).toString().contains("ingest.example"))
    }

    @Test
    fun `a failed add is retried on the next network event`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        target.addResult = LinkResult.SOCKET
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(setOf(0), target.links.keys)
        target.addResult = LinkResult.OK
        source.available(LinkTransport.CELLULAR, 201)
        assertEquals(setOf(0, 1), target.links.keys)
        assertEquals(201L, target.links.getValue(1).networkHandle)
    }

    @Test
    fun `after detach or stop nothing reaches the old sender`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached()
        links.detach(target)
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals(emptyList<String>(), target.calls)

        // A new sender (session switch) starts with both networks known.
        val next = FakeLinkTarget()
        val first = links.firstLink(endpoints)
        next.start(first)
        links.attach(next, first, endpoints)
        assertEquals(listOf("add 1 cell 200 192.168.1.20"), next.calls)

        val events = source.requests.getValue(LinkTransport.ETHERNET)
        links.stop()
        events.onAvailable(300) // late event of a released request
        assertEquals(1, next.calls.size)
        assertTrue(links.networks.value.isEmpty())
    }

    @Test
    fun `link shares reach the running sender at once and every later one`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        // Set before any sender: kept, applied when one attaches.
        links.setShares(mapOf(LinkTransport.WIFI to 90, LinkTransport.CELLULAR to 10, LinkTransport.ETHERNET to 100))
        attached()
        assertEquals(listOf("shares {0=90, 1=10, 2=100}"), target.calls)

        // A live change goes out at once; the same value again does nothing.
        links.setShares(mapOf(LinkTransport.WIFI to 50, LinkTransport.CELLULAR to 50, LinkTransport.ETHERNET to 100))
        links.setShares(mapOf(LinkTransport.WIFI to 50, LinkTransport.CELLULAR to 50, LinkTransport.ETHERNET to 100))
        assertEquals("shares {0=50, 1=50, 2=100}", target.calls.last())
        assertEquals(2, target.calls.size)

        // A link added later needs no new call: the sender keeps shares by link id.
        source.available(LinkTransport.CELLULAR, 200)
        assertEquals("add 1 cell 200 192.168.1.20", target.calls.last())

        // Out of range is clamped.
        links.setShares(mapOf(LinkTransport.WIFI to 250, LinkTransport.CELLULAR to -5))
        assertEquals("shares {0=100, 1=0}", target.calls.last())
        assertEquals(mapOf(LinkTransport.WIFI to 100, LinkTransport.CELLULAR to 0), links.shares.value)

        // Off: the failover (empty shares).
        links.setShares(null)
        assertEquals("shares {}", target.calls.last())
        assertEquals(null, links.shares.value)

        // A new sender after a switch starts with the failover: no call while off, the shares once on.
        links.detach(target)
        val next = FakeLinkTarget()
        val first = links.firstLink(endpoints)
        next.start(first)
        links.attach(next, first, endpoints)
        assertFalse(next.calls.any { it.startsWith("shares") })
        links.setShares(mapOf(LinkTransport.WIFI to 1, LinkTransport.CELLULAR to 9))
        assertEquals(listOf("shares {0=1, 1=9}"), next.calls.filter { it.startsWith("shares") })
        val again = FakeLinkTarget()
        again.start(first)
        links.detach(next)
        links.attach(again, first, endpoints)
        assertEquals("shares {0=1, 1=9}", again.calls.first())
    }

    @Test
    fun `each link share change logs one line with the shares only`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached(LinkEndpoints(lan, public))
        logs.clear()
        links.setShares(LinkShares(enabled = true).with(LinkTransport.CELLULAR, 10).wanted())
        links.setShares(LinkShares(enabled = true).with(LinkTransport.CELLULAR, 10).wanted())
        links.setShares(null)
        assertEquals(listOf("link shares wifi=100 cell=10 eth=100 relay=100", "link shares off (automatic split)"), logs)
        assertFalse(logs.any { it.contains("192.168") || it.contains("example") })
    }

    @Test
    fun `link shares model - defaults, clamping and what the sender gets`() {
        val off = LinkShares()
        assertFalse(off.enabled)
        assertEquals(null, off.wanted())
        assertEquals(LinkTransport.entries.associateWith { 100 }, off.shares)
        val on = off.copy(enabled = true).with(LinkTransport.WIFI, 90).with(LinkTransport.CELLULAR, 10)
        assertEquals(mapOf(LinkTransport.WIFI to 90, LinkTransport.CELLULAR to 10, LinkTransport.ETHERNET to 100, LinkTransport.RELAY to 100), on.wanted())
        assertEquals(100, on.with(LinkTransport.WIFI, 101).share(LinkTransport.WIFI))
        assertEquals(0, on.with(LinkTransport.WIFI, -1).share(LinkTransport.WIFI))
        // A missing entry counts as the default.
        assertEquals(100, LinkShares(enabled = true, shares = emptyMap()).share(LinkTransport.ETHERNET))
        // Switching off keeps the sliders' values for the next time.
        assertEquals(90, on.copy(enabled = false).share(LinkTransport.WIFI))
        assertEquals("link shares off (automatic split)", LinkShares.logLine(null))
    }

    @Test
    fun `link limits reach the running sender at once and every later one`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        // Defaults: a new sender gets no call (it starts without limits).
        attached()
        assertFalse(target.calls.any { it.startsWith("limits") })
        // Set live: at once, every transport by link id; the same again does nothing.
        val cap = LinkLimits().with(LinkTransport.CELLULAR, 10)
        links.setLimits(cap)
        links.setLimits(cap)
        assertEquals(listOf("limits {0=100, 1=10, 2=100, 3=100} USE_FULLY"), target.calls.filter { it.startsWith("limits") })
        links.setLimits(cap.copy(whenAlone = WhenAlone.KEEP_LIMIT))
        assertEquals("limits {0=100, 1=10, 2=100, 3=100} KEEP_LIMIT", target.calls.last())
        // Out of range is clamped.
        links.setLimits(LinkLimits(mapOf(LinkTransport.WIFI to 250, LinkTransport.CELLULAR to -5)))
        assertEquals("limits {0=100, 1=0, 2=100, 3=100} USE_FULLY", target.calls.last())
        assertEquals(0, links.limits.value.limit(LinkTransport.CELLULAR))
        // A new sender after a switch gets the limits when it attaches.
        links.detach(target)
        val next = FakeLinkTarget()
        val first = links.firstLink(endpoints)
        next.start(first)
        links.attach(next, first, endpoints)
        assertEquals(listOf("limits {0=100, 1=0, 2=100, 3=100} USE_FULLY"), next.calls.filter { it.startsWith("limits") })
    }

    @Test
    fun `saved limits given at start reach the first sender`() {
        val saved = LinkLimits().with(LinkTransport.CELLULAR, 0)
        val m = LinkManager(source, executor = { it.run() }, log = { logs += it }, initialLimits = saved, cellularOnDemand = { false })
        m.start()
        source.available(LinkTransport.WIFI, 100)
        val first = m.firstLink(endpoints)
        target.start(first)
        m.attach(target, first, endpoints)
        assertEquals(listOf("limits {0=100, 1=0, 2=100, 3=100} USE_FULLY"), target.calls.filter { it.startsWith("limits") })
        assertEquals(saved, m.limits.value)
    }

    @Test
    fun `link limits model - defaults, clamping, log line`() {
        val d = LinkLimits()
        assertEquals(WhenAlone.USE_FULLY, d.whenAlone)
        assertEquals(mapOf(0 to 100, 1 to 100, 2 to 100, 3 to 100), d.byLinkId())
        assertEquals(100, LinkLimits(emptyMap()).limit(LinkTransport.ETHERNET))
        assertEquals(100, d.with(LinkTransport.WIFI, 101).limit(LinkTransport.WIFI))
        assertEquals(0, d.with(LinkTransport.WIFI, -1).limit(LinkTransport.WIFI))
        logs.clear()
        links.setLimits(d.with(LinkTransport.CELLULAR, 10).copy(whenAlone = WhenAlone.KEEP_LIMIT))
        assertEquals(listOf("link limits wifi=100 cell=10 eth=100 relay=100, when alone keep the limit"), logs)
        assertEquals("link limits wifi=100 cell=100 eth=100 relay=100, when alone use fully", LinkLimits.logLine(d))
    }
}
