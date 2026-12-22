package com.streamwizard.irl.net.relay

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Loopback sockets: 127.0.0.2 is the camera, 127.0.0.1 the relay, the ingest and the strangers. */
class RelayForwarderTest {
    private val local = InetAddress.getByName("127.0.0.1")
    private val cameraIp = InetAddress.getByName("127.0.0.2")
    private val downstream = DatagramSocket(InetSocketAddress(local, 0))
    private val ingest = udp(local)
    private val camera = udp(cameraIp)
    private val stranger = udp(local)
    private val forwarder = RelayForwarder(downstream, upstreamSocket = { DatagramSocket(InetSocketAddress(local, 0)) })
    private val relayData = InetSocketAddress(local, downstream.localPort)
    private val ingestAddr = InetSocketAddress(local, ingest.localPort)

    @After
    fun tearDown() {
        forwarder.stop()
        listOf(ingest, camera, stranger).forEach { it.close() }
    }

    @Test
    fun `forwards both ways unchanged`() {
        forwarder.start()
        forwarder.point(cameraIp, ingestAddr)
        assertTrue(forwarder.forwarding)

        val payload = ByteArray(1200) { it.toByte() }
        send(camera, payload, relayData)
        val up = receive(ingest)!!
        assertArrayEquals(payload, up.data.copyOf(up.length))

        // The ingest answers the address it saw: the relay's upstream socket.
        send(ingest, byteArrayOf(9, 8, 7), up.socketAddress)
        val down = receive(camera)!!
        assertArrayEquals(byteArrayOf(9, 8, 7), down.data.copyOf(down.length))
        assertEquals(relayData, down.socketAddress)

        // Counted right after the send, so the packet can be here before the count is.
        waitFor { forwarder.upBytes.get() == 1200L && forwarder.downBytes.get() == 3L }
        assertEquals(1, forwarder.upPackets.get())
        assertEquals(1200, forwarder.upBytes.get())
        assertEquals(1, forwarder.downPackets.get())
        assertEquals(3, forwarder.downBytes.get())
        assertEquals(0, forwarder.drops.get())
    }

    @Test
    fun `each drop reason is logged at its first and every 100th time`() {
        val lines = java.util.concurrent.CopyOnWriteArrayList<String>()
        val down = DatagramSocket(InetSocketAddress(local, 0))
        val f = RelayForwarder(down, { DatagramSocket(InetSocketAddress(local, 0)) }, { lines += it })
        try {
            f.start()
            f.point(cameraIp, null)
            val to = InetSocketAddress(local, down.localPort)
            repeat(100) { send(camera, byteArrayOf(1), to) }
            send(stranger, byteArrayOf(1), to)
            // The line is logged after the count: wait for the last one.
            waitFor { f.drops.get() == 101L && lines.size == 3 }
            assertEquals(
                listOf(
                    "relay drop: no upstream (ingest not resolved or socket failed) (x1)",
                    "relay drop: no upstream (ingest not resolved or socket failed) (x100)",
                    "relay drop: not the paired camera (x1)",
                ),
                lines.toList(),
            )
        } finally {
            f.stop()
        }
    }

    @Test
    fun `only the paired peer is forwarded upstream`() {
        forwarder.start()
        forwarder.point(cameraIp, ingestAddr)
        send(stranger, byteArrayOf(1), relayData)
        assertNull(receive(ingest, 300))
        waitFor { forwarder.drops.get() == 1L }
        assertEquals(0, forwarder.upPackets.get())
    }

    @Test
    fun `only the ingest is forwarded downstream`() {
        forwarder.start()
        forwarder.point(cameraIp, ingestAddr)
        send(camera, byteArrayOf(1), relayData)
        val up = receive(ingest)!!
        // Someone else finds the upstream port: dropped, the camera hears nothing.
        send(stranger, byteArrayOf(2), up.socketAddress)
        assertNull(receive(camera, 300))
        waitFor { forwarder.drops.get() == 1L }
    }

    @Test
    fun `unpointed - nothing is forwarded, and stop closes the sockets`() {
        forwarder.start()
        forwarder.point(cameraIp, null)
        assertFalse(forwarder.forwarding)
        send(camera, byteArrayOf(1), relayData)
        assertNull(receive(ingest, 300))

        forwarder.point(cameraIp, ingestAddr)
        forwarder.clearUpstream()
        assertFalse(forwarder.forwarding)

        forwarder.stop()
        assertTrue(downstream.isClosed)
        forwarder.point(cameraIp, ingestAddr)
        assertFalse(forwarder.forwarding)
    }

    companion object {
        fun udp(ip: InetAddress) = DatagramSocket(InetSocketAddress(ip, 0)).apply { soTimeout = 2_000 }

        fun send(s: DatagramSocket, b: ByteArray, to: java.net.SocketAddress) = s.send(DatagramPacket(b, b.size, to))

        fun receive(s: DatagramSocket, timeoutMs: Int = 2_000): DatagramPacket? {
            s.soTimeout = timeoutMs
            val p = DatagramPacket(ByteArray(2048), 2048)
            return try {
                s.receive(p)
                p
            } catch (e: SocketTimeoutException) {
                null
            }
        }

        fun waitFor(timeoutMs: Long = 2_000, cond: () -> Boolean) {
            val end = System.currentTimeMillis() + timeoutMs
            while (!cond()) {
                check(System.currentTimeMillis() < end) { "condition not met in $timeoutMs ms" }
                Thread.sleep(10)
            }
        }
    }
}
