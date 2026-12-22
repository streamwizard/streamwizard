package com.streamwizard.irl.net

import java.net.InetAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HotspotAnswererTest {
    private fun ip(s: String) = InetAddress.getByName(s)

    // A phone with Wi-Fi sharing: a Wi-Fi client on wlan0, its hotspot on swlan0 (invented addresses).
    private val wifi = ip("192.168.1.40")
    private val cellular = ip("10.20.0.9")
    private val hotspot = ip("10.42.0.1")
    private val camera = ip("10.42.0.25")

    /** The kernel's route choice: hotspot clients via swlan0, the Wi-Fi LAN via wlan0, the rest via cellular. */
    private fun route(to: InetAddress): InetAddress? = when {
        to.hostAddress!!.startsWith("10.42.0.") -> hotspot
        to.hostAddress!!.startsWith("192.168.1.") -> wifi
        to.hostAddress == "10.99.0.1" -> null
        else -> cellular
    }

    private val req = HotspotPeer.request()
    private var now = 0L
    private var ownReads = 0
    private var radioReads = 0
    private var radio: PeerRadio? = PeerRadio("Vodafone", 3)
    private val drops = mutableListOf<String>()
    private val answerer = HotspotAnswerer(
        { ownReads++; setOf(wifi, cellular, ip("fe80::1")) }, ::route, { radioReads++; radio }, { now },
        onDrop = { drops += it },
    )

    @Test
    fun `answers a hotspot client only`() {
        assertEquals(PeerRadio("Vodafone", 3), HotspotPeer.parseResponse(answerer.answer(req, req.size, camera)!!))
        assertTrue(drops.isEmpty())
        // Private, but on the carrier's 10.x or the Wi-Fi LAN: reached via an own address.
        assertNull(answerer.answer(req, req.size, ip("10.20.0.2")))
        assertNull(answerer.answer(req, req.size, ip("192.168.1.20")))
        assertNull("no route", answerer.answer(req, req.size, ip("10.99.0.1")))
        assertNull(answerer.answer(req, req.size, ip("8.8.8.8")))
        assertNull(answerer.answer("SWHQ2".toByteArray(), 5, camera))
        assertEquals(5, drops.size)
        assertTrue(drops[0], drops[0].contains("not the hotspot"))
        assertTrue(drops[1], drops[1].contains("via /192.168.1.40"))
        assertTrue(drops[2], drops[2].startsWith("no route"))
        assertTrue(drops[3], drops[3].startsWith("not a private source"))
        assertTrue(drops[4], drops[4].startsWith("not a request"))
    }

    @Test
    fun `a route out of a public address is not the hotspot`() {
        val a = HotspotAnswerer({ emptySet() }, { ip("100.70.1.2") }, { radio }, { now })
        assertNull(a.answer(req, req.size, camera))
    }

    @Test
    fun `a failed connect's wildcard address is not the hotspot`() {
        for (wildcard in listOf("0.0.0.0", "::")) {
            assertNull(wildcard, HotspotAnswerer({ emptySet() }, { ip(wildcard) }, { radio }, { now }).answer(req, req.size, camera))
        }
    }

    @Test
    fun `unreadable own addresses answer nobody`() {
        val a = HotspotAnswerer({ null }, ::route, { radio }, { now }, onDrop = { drops += it })
        assertNull(a.answer(req, req.size, camera))
        assertTrue(drops.single(), drops.single().contains("unreadable"))
    }

    @Test
    fun `route is looked up once per source per refresh`() {
        var routes = 0
        val a = HotspotAnswerer({ setOf(wifi) }, { routes++; route(it) }, { radio }, { now })
        repeat(50) { a.answer(req, req.size, camera) }
        repeat(50) { a.answer(req, req.size, ip("192.168.1.20")) }
        assertEquals(2, routes)
        now = HotspotAnswerer.CACHE_MS
        a.answer(req, req.size, camera)
        assertEquals(3, routes)
    }

    @Test
    fun `no own network at all still answers the hotspot client`() {
        val a = HotspotAnswerer({ emptySet() }, ::route, { null }, { now })
        assertEquals(HotspotPeer.NO_CARRIER, HotspotPeer.parseResponse(a.answer(req, req.size, camera)!!))
    }

    @Test
    fun `reads own addresses and radio at most once a second, only for valid requests`() {
        assertNull(answerer.answer("nope!".toByteArray(), 5, camera))
        assertEquals(0, radioReads)
        repeat(100) { answerer.answer(req, req.size, camera) }
        assertEquals(1, radioReads)
        assertEquals(1, ownReads)
        now = 999
        answerer.answer(req, req.size, camera)
        assertEquals(1, radioReads)
        now = 1_000
        radio = null
        val reply = answerer.answer(req, req.size, camera)
        assertEquals("no carrier still answers", HotspotPeer.NO_CARRIER, reply?.let { HotspotPeer.parseResponse(it) })
        assertEquals(2, radioReads)
        assertEquals(2, ownReads)
    }
}
