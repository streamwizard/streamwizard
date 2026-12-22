package com.streamwizard.irl.net

import com.streamwizard.irl.net.relay.RelayClient
import com.streamwizard.irl.net.relay.RelayNetworkSource
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The relay link (SWIRL-72): a transport whose link goes unbound to the relay phone. */
class LinkManagerRelayTest {
    private val source = FakeNetworkSource().apply { vias = mapOf(LinkTransport.RELAY to RELAY_PHONE) }
    private val logs = CopyOnWriteArrayList<String>()
    private val links = LinkManager(source, executor = { it.run() }, log = { logs += it })
    private val target = FakeLinkTarget()
    private val lan = IngestEndpoint("192.168.1.20", 7000)
    private val public = IngestEndpoint("ingest.example", 7000)

    private fun attached(ep: LinkEndpoints): LinkSpec {
        val first = runBlocking { links.awaitFirstLink(ep, timeoutMs = 50) }
        target.start(first)
        links.attach(target, first, ep)
        return first
    }

    @Test
    fun `relay added unbound to the relay phone, told the cellular ingest, removed when it goes`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached(LinkEndpoints(lan, cellular = public))

        source.available(LinkTransport.RELAY, RelayClient.HANDLE)
        assertEquals(listOf("add 3 relay 0 192.168.49.1"), target.calls)
        assertEquals(LinkSpec(3, LinkKind.RELAY, 0, RELAY_PHONE), target.links[3])
        // The relay forwards to where a cellular link would send.
        assertEquals(listOf(public), source.viaIngests.distinct())
        assertEquals(setOf(0, 3), links.linkNetworks)

        source.lost(LinkTransport.RELAY, RelayClient.HANDLE)
        assertEquals("remove 3", target.calls.last())
        assertEquals(setOf(0), target.links.keys)
    }

    @Test
    fun `relay is never the first link, and wifi and cellular are unchanged beside it`() {
        links.start()
        source.available(LinkTransport.RELAY, RelayClient.HANDLE)
        source.available(LinkTransport.CELLULAR, 200)
        val first = attached(LinkEndpoints(lan))
        assertEquals(LinkSpec(1, LinkKind.CELLULAR, 200, lan), first)
        source.available(LinkTransport.WIFI, 100)
        assertTrue(target.calls.containsAll(listOf("add 0 wifi 100 192.168.1.20", "add 3 relay 0 192.168.49.1")))
        assertEquals(LinkSpec(0, LinkKind.WIFI, 100, lan), target.links[0])
    }

    @Test
    fun `limits carry the relay's link id`() {
        links.start()
        source.available(LinkTransport.WIFI, 100)
        attached(LinkEndpoints(lan))
        links.setLimits(LinkLimits().with(LinkTransport.RELAY, 40))
        assertEquals("limits {0=100, 1=100, 2=100, 3=40} USE_FULLY", target.calls.last())
    }

    @Test
    fun `RelayNetworkSource serves the relay transport and passes the rest on`() {
        val base = FakeNetworkSource()
        val client = RelayClient()
        val s = RelayNetworkSource(base, client)
        val none = object : NetworkEvents {
            override fun onAvailable(handle: Long) = Unit
            override fun onLost(handle: Long) = Unit
        }
        val relayToken = s.request(LinkTransport.RELAY, none)!!
        s.request(LinkTransport.WIFI, none)
        assertEquals(setOf(LinkTransport.WIFI), base.requests.keys)
        s.release(relayToken)
        assertEquals(emptyList<Any>(), base.released)
        s.release(LinkTransport.WIFI)
        assertEquals(listOf<Any>(LinkTransport.WIFI), base.released)
        // No relay connected yet: no address to send to; other transports go to the ingest.
        assertNull(s.via(LinkTransport.RELAY, public))
        assertNull(s.via(LinkTransport.CELLULAR, public))
    }

    private companion object {
        val RELAY_PHONE = IngestEndpoint("192.168.49.1", 47820)
    }
}
