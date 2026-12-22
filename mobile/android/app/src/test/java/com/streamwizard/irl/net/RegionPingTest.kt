package com.streamwizard.irl.net

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RegionPingTest {
    private fun region(id: String, port: Int?, host: String = "127.0.0.1") = IngestRegion(id, id, port?.let { IngestEndpoint(host, it) })

    /** Answered RTTs (µs) per ping port; a port without a script never answers (hangs). */
    private class ScriptedPinger(private val script: Map<Int, List<Long>>) : RegionPinger {
        val calls = AtomicInteger()

        override suspend fun rtts(target: IngestEndpoint): List<Long> {
            calls.incrementAndGet()
            return script[target.port] ?: awaitCancellation()
        }
    }

    @Test
    fun `lowest median of at least 2 answers wins`() = runTest {
        // a: median 50 despite a spike; b: one answer only, does not compete; c: none.
        val pinger = ScriptedPinger(mapOf(1 to listOf(50, 10, 900_000), 2 to listOf(5), 3 to emptyList()))
        assertEquals("a", fastestRegion(listOf(region("a", 1), region("b", 2), region("c", 3)), pinger))
        // Two answers do compete.
        val two = ScriptedPinger(mapOf(1 to listOf(50, 10, 900_000), 2 to listOf(30, 40)))
        assertEquals("b", fastestRegion(listOf(region("a", 1), region("b", 2)), two))
    }

    @Test
    fun `no qualifying answer, one ping target or no regions gives no region`() = runTest {
        val sparse = ScriptedPinger(mapOf(1 to listOf(5), 2 to emptyList()))
        assertNull(fastestRegion(listOf(region("a", 1), region("b", 2)), sparse))
        assertNull(fastestRegion(emptyList(), sparse))
        // One ping target is no choice: nothing is pinged.
        val one = ScriptedPinger(mapOf(1 to listOf(5, 5, 5)))
        assertNull(fastestRegion(listOf(region("a", 1), region("b", null)), one))
        assertEquals(0, one.calls.get())
    }

    @Test
    fun `a tie goes to the server's order`() = runTest {
        val pinger = ScriptedPinger(mapOf(1 to listOf(20, 20, 20), 2 to listOf(20, 20, 20)))
        assertEquals("a", fastestRegion(listOf(region("a", 1), region("b", 2)), pinger))
    }

    @Test
    fun `a hanging region does not hold the choice past the deadline`() = runTest {
        val pinger = ScriptedPinger(mapOf(2 to listOf(40, 40, 40)))
        assertEquals("b", fastestRegion(listOf(region("hangs", 1), region("b", 2)), pinger))
        assertEquals(AUTO_DEADLINE_MS, currentTime)
    }

    /** A loopback echo server answering each request with the datagrams `answer(request)`. */
    private fun echoServer(answer: (ByteArray) -> List<ByteArray>): DatagramSocket {
        val socket = DatagramSocket(0, InetAddress.getLoopbackAddress())
        thread(isDaemon = true) {
            val buf = ByteArray(2048)
            runCatching {
                while (true) {
                    val p = DatagramPacket(buf, buf.size)
                    socket.receive(p)
                    answer(buf.copyOf(p.length)).forEach { socket.send(DatagramPacket(it, it.size, p.socketAddress)) }
                }
            }
        }
        return socket
    }

    private fun DatagramSocket.target() = IngestEndpoint("127.0.0.1", localPort)

    /** The default network, counting resolves and sockets; resolving [hangHost] blocks until [release]. */
    private class CountingNetwork(private val hangHost: String = "") : PingNetwork {
        val resolves = AtomicInteger()
        val sockets = AtomicInteger()
        val release = CountDownLatch(1)

        override fun resolve(host: String): InetAddress {
            resolves.incrementAndGet()
            if (host == hangHost) release.await()
            return PingNetwork.DEFAULT.resolve(host)
        }

        override fun socket(): DatagramSocket = PingNetwork.DEFAULT.socket().also { sockets.incrementAndGet() }
    }

    @Test
    fun `udp pinger resolves once, sends 3 16 B requests on the network's sockets, takes only its own reply`() = runBlocking {
        val seen = mutableListOf<ByteArray>()
        val server = echoServer { req ->
            synchronized(seen) { seen += req }
            listOf(UdpEchoPinger.REPLY + ByteArray(8), UdpEchoPinger.REPLY + req.copyOfRange(8, 16))
        }
        val net = CountingNetwork()
        val pinger = UdpEchoPinger(timeoutMs = 500, network = { net })
        assertEquals(3, pinger.rtts(server.target()).size)
        assertEquals(1, net.resolves.get())
        assertEquals(3, net.sockets.get())
        synchronized(seen) {
            assertEquals(3, seen.size)
            seen.forEach { assertEquals(UdpEchoPinger.REQUEST.toList() to 16, it.copyOf(8).toList() to it.size) }
        }

        val wrongNonce = echoServer { listOf(UdpEchoPinger.REPLY + ByteArray(8)) }
        val echoesRequest = echoServer { listOf(it) } // a reply is never the request itself
        val silent = echoServer { emptyList() }
        for (s in listOf(wrongNonce, echoesRequest, silent)) assertEquals(emptyList<Long>(), pinger.rtts(s.target()))
        val closed = DatagramSocket(0, InetAddress.getLoopbackAddress()).use { it.localPort } // nobody listens after close
        assertEquals(emptyList<Long>(), pinger.rtts(IngestEndpoint("127.0.0.1", closed)))
        listOf(server, wrongNonce, echoesRequest, silent).forEach { it.close() }
    }

    @Test
    fun `a hanging resolve or a cancel returns at once with the real pinger`() = runBlocking {
        val server = echoServer { req -> listOf(UdpEchoPinger.REPLY + req.copyOfRange(8, 16)) }
        val net = CountingNetwork(hangHost = "hangs.invalid")
        val pinger = UdpEchoPinger(network = { net })
        val start = System.nanoTime()
        val picked = fastestRegion(listOf(region("hangs", 9, host = "hangs.invalid"), region("ok", server.localPort)), pinger, deadlineMs = 400)
        val ms = (System.nanoTime() - start) / 1_000_000
        assertEquals("ok", picked)
        assertTrue("took $ms ms", ms < 800)
        net.release.countDown()

        // Stop while every echo waits on a silent server: the 1 s receive ends with its socket.
        val silent = echoServer { emptyList() }
        val job = launch(Dispatchers.Default) { pinger.rtts(silent.target()) }
        delay(100)
        val t = System.nanoTime()
        job.cancelAndJoin()
        val cancelMs = (System.nanoTime() - t) / 1_000_000
        assertTrue("cancel took $cancelMs ms", cancelMs < 200)
        listOf(server, silent).forEach { it.close() }
    }

    @Test
    fun `LinkManager pings on the first link's network, else the default one`() = runBlocking {
        val asked = CopyOnWriteArrayList<Long>()
        val net = CountingNetwork()
        val fake = FakeNetworkSource()
        val source = object : NetworkSource by fake {
            override fun pingNetwork(handle: Long): PingNetwork = net.also { asked += handle }
        }
        val links = LinkManager(source, executor = { it.run() }, log = {})
        val server = echoServer { req -> listOf(UdpEchoPinger.REPLY + req.copyOfRange(8, 16)) }
        // Not started (a session got before Go Live): the default network.
        assertEquals(3, links.regionPinger().rtts(server.target()).size)
        assertEquals(emptyList<Long>(), asked)
        // Started: Wi-Fi before cellular, as the first link.
        links.start()
        fake.available(LinkTransport.CELLULAR, 7)
        fake.available(LinkTransport.WIFI, 5)
        assertEquals(3, links.regionPinger().rtts(server.target()).size)
        assertEquals(listOf(5L), asked)
        assertEquals(3, net.sockets.get())
        links.stop()
        server.close()
    }
}
