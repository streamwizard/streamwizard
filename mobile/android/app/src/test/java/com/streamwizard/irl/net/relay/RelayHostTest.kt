package com.streamwizard.irl.net.relay

import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.NetworkEvents
import com.streamwizard.irl.net.relay.RelayForwarderTest.Companion.receive
import com.streamwizard.irl.net.relay.RelayForwarderTest.Companion.send
import com.streamwizard.irl.net.relay.RelayForwarderTest.Companion.udp
import com.streamwizard.irl.net.relay.RelayForwarderTest.Companion.waitFor
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicLong
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** [RelayHost] and [RelayClient] over loopback: 127.0.0.1 is the relay and the ingest, 127.0.0.2 the camera. */
class RelayHostTest {
    private val local = InetAddress.getByName("127.0.0.1")
    private val cameraIp = InetAddress.getByName("127.0.0.2")
    private val clock = AtomicLong(1_000_000)
    @Volatile private var cell = CellularInfo(up = true, carrier = "KPN", signal = 3)
    private val ingest = udp(local)
    private val port = freePortPair()
    /** Lets a test hold the lookup ([RelayHost] must keep answering meanwhile). */
    @Volatile private var dnsGate = CountDownLatch(0)
    private val host = RelayHost(
        local, port,
        resolve = { dnsGate.await(); if (it == "ingest.test") local else null },
        upstreamSocket = { DatagramSocket(InetSocketAddress(local, 0)) },
        cellular = { cell },
        nowMs = clock::get,
        // The ingest is on loopback here; the app keeps the public-only default.
        allowed = { true },
    )
    private val events = CopyOnWriteArrayList<String>()
    private val client = RelayClient(
        socketFactory = { DatagramSocket(InetSocketAddress(cameraIp, 0)) },
        intervalMs = 50,
    )

    @After
    fun tearDown() {
        client.disconnect()
        host.stop()
        ingest.close()
    }

    @Test
    fun `camera pairs, the link is available, data flows to the ingest and back`() {
        host.start()
        client.watch(object : NetworkEvents {
            override fun onAvailable(handle: Long) { events += "available $handle" }
            override fun onLost(handle: Long) { events += "lost $handle" }
        })
        client.connect(local, port)
        waitFor { events == listOf("available 0") }
        assertEquals("KPN", client.status.value?.carrier)
        assertEquals(3, client.status.value?.signal)
        // The relay answers the camera first, then publishes its state.
        waitFor { host.state.value.cameraConnected }

        // The link sends to the relay's data port; the relay forwards to the ingest it was told.
        assertEquals(IngestEndpoint("127.0.0.1", port), client.route(IngestEndpoint("ingest.test", ingest.localPort)))
        waitFor { client.status.value?.forwarding == true }
        val camera = udp(cameraIp)
        send(camera, byteArrayOf(1, 2, 3), InetSocketAddress(local, port))
        val up = receive(ingest)!!
        assertArrayEquals(byteArrayOf(1, 2, 3), up.data.copyOf(up.length))
        send(ingest, byteArrayOf(4), up.socketAddress)
        assertArrayEquals(byteArrayOf(4), receive(camera)!!.data.copyOf(1))
        waitFor { client.status.value?.upPackets == 1L && client.status.value?.downPackets == 1L }
        camera.close()

        // The stream ended (the relay request released): the relay stops forwarding.
        client.route(null)
        waitFor { client.status.value?.forwarding == false }
        assertTrue(client.status.value!!.cellularUp)

        client.disconnect()
        assertEquals(listOf("available 0", "lost 0"), events)
        assertNull(client.status.value)
    }

    @Test
    fun `no cellular on the relay - not available, nothing forwarded`() {
        cell = CellularInfo(up = false)
        host.start()
        client.watch(object : NetworkEvents {
            override fun onAvailable(handle: Long) { events += "available" }
            override fun onLost(handle: Long) { events += "lost" }
        })
        client.connect(local, port)
        client.route(IngestEndpoint("ingest.test", ingest.localPort))
        waitFor { client.status.value != null }
        Thread.sleep(200)
        assertEquals(emptyList<String>(), events)
        assertFalse(client.status.value!!.forwarding)

        // Cellular comes back: the next SETUP points the forwarder.
        cell = CellularInfo(up = true)
        waitFor { events == listOf("available") && client.status.value?.forwarding == true }
    }

    @Test
    fun `a slow lookup does not hold up STATUS`() {
        dnsGate = CountDownLatch(1)
        host.start()
        client.connect(local, port)
        client.route(IngestEndpoint("ingest.test", ingest.localPort))
        Thread.sleep(RelayClient.STALE_MS / 2)
        // Several SETUPs answered while the lookup hangs.
        assertEquals(false, client.status.value?.forwarding)
        dnsGate.countDown()
        waitFor { client.status.value?.forwarding == true }
    }

    @Test
    fun `local and special ingest addresses are refused`() {
        val refused = listOf(
            "127.0.0.1", "0.0.0.0", "0.1.2.3", "10.1.2.3", "172.16.0.1", "192.168.49.1", "169.254.1.1",
            "100.64.0.1", "100.127.255.254", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "fec0::1", "ff02::1",
            // NAT64 around a private or a public IPv4.
            "64:ff9b::c0a8:101", "64:ff9b::a00:1",
        )
        for (a in refused) assertFalse(a, RelayHost.isPublic(InetAddress.getByName(a)))
        for (a in listOf("8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "2001:4860:4860::8888", "64:ff9b::808:808")) assertTrue(a, RelayHost.isPublic(InetAddress.getByName(a)))

        // The default filter: a loopback ingest is never forwarded to.
        val other = freePortPair()
        val strict = RelayHost(local, other, { local }, { DatagramSocket(InetSocketAddress(local, 0)) }, { cell })
        strict.start()
        try {
            val first = control(cameraIp, RelaySetup("ingest.test", ingest.localPort), other)
            assertFalse(first.forwarding)
            Thread.sleep(600)
            assertFalse(control(cameraIp, RelaySetup("ingest.test", ingest.localPort), other).forwarding)
            waitFor { strict.state.value.problem == RelayHost.PROBLEM_NOT_PUBLIC }
        } finally {
            strict.stop()
        }
    }

    @Test
    fun `a busy control port leaves no data socket behind`() {
        val other = freePortPair()
        DatagramSocket(InetSocketAddress(local, other + 1)).use {
            assertThrows(java.net.SocketException::class.java) {
                RelayHost(local, other, { local }, { DatagramSocket() }, { cell })
            }
        }
        DatagramSocket(InetSocketAddress(local, other)).close()
    }

    @Test
    fun `an unknown ingest host is not forwarded`() {
        host.start()
        client.connect(local, port)
        client.route(IngestEndpoint("elsewhere.test", 7000))
        waitFor { client.status.value != null }
        Thread.sleep(200)
        assertFalse(client.status.value!!.forwarding)
        waitFor { host.state.value.problem == RelayHost.PROBLEM_NO_DNS }
    }

    @Test
    fun `a VPN refusing the mobile data socket is named on the relay`() {
        val other = freePortPair()
        val lines = CopyOnWriteArrayList<String>()
        val vpn = RelayHost(
            local, other, { local },
            // As Network.bindSocket under a VPN without bypass.
            { throw java.net.SocketException("Binding socket to network 101 failed: EPERM (Operation not permitted)") },
            { cell }, allowed = { true }, log = { lines += it },
        )
        vpn.start()
        try {
            control(cameraIp, RelaySetup("ingest.test", ingest.localPort), other)
            Thread.sleep(600)
            assertFalse(control(cameraIp, RelaySetup("ingest.test", ingest.localPort), other).forwarding)
            waitFor { vpn.state.value.problem == RelayHost.PROBLEM_VPN }
            // Logged once although each SETUP retries; no address in it.
            assertEquals(listOf("relay ingest lookup ok (v4), upstream socket failed: SocketException (EPERM)"), lines.distinct())
            assertEquals(1, lines.size)
        } finally {
            vpn.stop()
        }
    }

    @Test
    fun `a second camera is ignored until the first is silent, then forwarding stops`() {
        host.start()
        // The lookup runs aside: a later SETUP's answer says forwarding.
        waitFor { control(cameraIp, RelaySetup("ingest.test", ingest.localPort)).forwarding }
        // Another address in the group gets no answer while the first is paired.
        val otherIp = InetAddress.getByName("127.0.0.3")
        assertNull(controlOrNull(otherIp, RelaySetup("ingest.test", ingest.localPort)))

        clock.addAndGet(RelayHost.PEER_TIMEOUT_MS + 1)
        waitFor { !host.state.value.cameraConnected }
        assertFalse(host.state.value.status.forwarding)
        // Free again: the other one pairs.
        assertTrue(control(otherIp, RelaySetup("", 0)).cellularUp)
    }

    @Test
    fun `an address outside the group's subnet never pairs`() {
        host.start()
        assertNull(controlOrNull(InetAddress.getByName("127.0.1.5"), RelaySetup("", 0)))
        assertFalse(host.state.value.cameraConnected)
        assertTrue(RelayHost.sameSubnet(InetAddress.getByName("192.168.49.1"), InetAddress.getByName("192.168.49.77")))
        assertFalse(RelayHost.sameSubnet(InetAddress.getByName("192.168.49.1"), InetAddress.getByName("192.168.48.77")))
    }

    private fun control(from: InetAddress, s: RelaySetup, at: Int = port): RelayStatus = controlOrNull(from, s, at)!!

    private fun controlOrNull(from: InetAddress, s: RelaySetup, at: Int = port): RelayStatus? = udp(from).use { sock ->
        val b = RelayControl.encodeSetup(s)
        sock.send(DatagramPacket(b, b.size, InetSocketAddress(local, at + 1)))
        receive(sock, 500)?.let { RelayControl.decodeStatus(it.data, it.length) }
    }

    private fun freePortPair(): Int {
        repeat(50) {
            val a = DatagramSocket(InetSocketAddress(local, 0))
            val p = a.localPort
            val ok = p < 65535 && runCatching { DatagramSocket(InetSocketAddress(local, p + 1)).close() }.isSuccess
            a.close()
            if (ok) return p
        }
        error("no free port pair")
    }
}
