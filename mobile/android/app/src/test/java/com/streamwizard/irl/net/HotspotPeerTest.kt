package com.streamwizard.irl.net

import java.net.InetAddress
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HotspotPeerTest {
    private val kpn = PeerRadio("KPN", 4)

    private fun ip(s: String) = InetAddress.getByName(s)

    @Test
    fun `response round trips`() {
        val bytes = HotspotPeer.encodeResponse(kpn)
        assertArrayEquals("SWHR1".toByteArray() + byteArrayOf(4) + "KPN".toByteArray(), bytes)
        assertEquals(kpn, HotspotPeer.parseResponse(bytes))
        assertEquals(PeerRadio("Telefónica", 0), HotspotPeer.parseResponse(HotspotPeer.encodeResponse(PeerRadio("Telefónica", 0))))
    }

    @Test
    fun `parse rejects bad magic, oversize, short and bars out of range`() {
        val good = HotspotPeer.encodeResponse(kpn)
        assertNull(HotspotPeer.parseResponse("SWHQ1".toByteArray() + byteArrayOf(2)))
        assertNull(HotspotPeer.parseResponse(good.copyOf().also { it[0] = 'X'.code.toByte() }))
        assertNull(HotspotPeer.parseResponse(good + ByteArray(HotspotPeer.MAX_PACKET)))
        assertNull(HotspotPeer.parseResponse("SWHR1".toByteArray()))
        assertNull(HotspotPeer.parseResponse(good.copyOf().also { it[5] = 5 }))
        assertNull(HotspotPeer.parseResponse(good.copyOf().also { it[5] = -1 }))
        // A length past the buffer is not read.
        assertNull(HotspotPeer.parseResponse(good, good.size + 1))
        assertEquals(PeerRadio("KP", 4), HotspotPeer.parseResponse(good, good.size - 1))
    }

    @Test
    fun `carrier is sanitized and capped on both ends`() {
        assertEquals("KPN", HotspotPeer.sanitizeCarrier(" K\u0000P\nN‮ "))
        assertEquals(32, HotspotPeer.sanitizeCarrier("x".repeat(100)).length)
        val parsed = HotspotPeer.parseResponse("SWHR1".toByteArray() + byteArrayOf(1) + "a\u0007b".toByteArray())
        assertEquals(PeerRadio("ab", 1), parsed)
        // Wide characters: the reply stays small.
        val wide = HotspotPeer.encodeResponse(PeerRadio("📶".repeat(40), 2))
        assertTrue(wide.size <= 6 + HotspotPeer.MAX_CARRIER_BYTES)
        assertEquals(2, HotspotPeer.parseResponse(wide)!!.bars)
        assertEquals(4, HotspotPeer.encodeResponse(PeerRadio("A", 9))[5].toInt())
    }

    @Test
    fun `request is exact`() {
        assertTrue(HotspotPeer.isRequest(HotspotPeer.request()))
        assertFalse(HotspotPeer.isRequest(HotspotPeer.request() + byteArrayOf(0)))
        assertFalse(HotspotPeer.isRequest("SWHQ2".toByteArray()))
        assertTrue(HotspotPeer.isRequest(HotspotPeer.request() + byteArrayOf(0), 5))
    }

    @Test
    fun `empty carrier after sanitizing is no carrier`() {
        assertEquals(HotspotPeer.NO_CARRIER, HotspotPeer.parseResponse("SWHR1".toByteArray() + byteArrayOf(3)))
        assertEquals(HotspotPeer.NO_CARRIER, HotspotPeer.parseResponse("SWHR1".toByteArray() + byteArrayOf(3) + " \u0000\n".toByteArray()))
        assertEquals(HotspotPeer.NO_CARRIER, HotspotPeer.parseResponse(HotspotPeer.encodeResponse(HotspotPeer.NO_CARRIER)))
        assertEquals(6, HotspotPeer.encodeResponse(HotspotPeer.NO_CARRIER).size)
    }

    @Test
    fun `private source check`() {
        for (ok in listOf("192.168.43.20", "10.1.2.3", "172.16.0.9", "169.254.1.1")) assertTrue(ok, HotspotPeer.isPrivateSource(ip(ok)))
        for (bad in listOf("8.8.8.8", "172.32.0.1", "fe80::1", "127.0.0.1")) assertFalse(bad, HotspotPeer.isPrivateSource(ip(bad)))
    }
}
