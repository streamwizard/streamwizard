package com.streamwizard.irl.net.relay

import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * The relay phone's data path (SWIRL-72): the camera phone's already-encrypted stream datagrams
 * from [downstream] (the Wi-Fi Direct side) go out unchanged on an upstream socket (the relay's
 * cellular, from [upstreamSocket]) to the one ingest the camera named, and the ingest's replies go
 * back to the camera. Never an open proxy: downstream only the paired [point] peer's address is
 * accepted, upstream only the resolved ingest address and port; everything else is a drop. Never
 * logs an address or a payload. Two threads: one per socket.
 */
class RelayForwarder(
    private val downstream: DatagramSocket,
    /** A new socket for the upstream side (the app: bound to the cellular network). Throws when there is none. */
    private val upstreamSocket: () -> DatagramSocket,
    /** Debug lines (the app: debug builds only); never an address. */
    private val log: (String) -> Unit = {},
) {
    val upPackets = AtomicLong()
    val upBytes = AtomicLong()
    val downPackets = AtomicLong()
    val downBytes = AtomicLong()
    val drops = AtomicLong()

    @Volatile private var peer: InetAddress? = null

    /** The camera's sender socket as last seen (its port may change on a rebind). */
    @Volatile private var peerAddress: SocketAddress? = null

    @Volatile private var ingest: InetSocketAddress? = null

    @Volatile private var upstream: DatagramSocket? = null

    @Volatile private var stopped = false

    private val dropCounts = ConcurrentHashMap<String, AtomicLong>()

    /** True while an upstream socket points at an ingest. */
    val forwarding: Boolean get() = upstream != null

    fun start() {
        Thread({ downLoop() }, "swirl-relay-down").apply { isDaemon = true; start() }
    }

    /**
     * Forwards [peer]'s datagrams to [ingest] (a new upstream socket when the ingest changes).
     * Null [peer] or [ingest]: nothing is forwarded. Throws when [upstreamSocket] does.
     */
    @Synchronized
    fun point(peer: InetAddress?, ingest: InetSocketAddress?) {
        if (stopped) return
        if (peer != this.peer) peerAddress = null
        this.peer = peer
        if (ingest == this.ingest && (ingest == null || upstream != null)) return
        closeUpstream()
        this.ingest = ingest
        if (peer == null || ingest == null) return
        val s = upstreamSocket()
        upstream = s
        log("relay upstream socket ready (ingest ${family(ingest.address)})")
        Thread({ upLoop(s) }, "swirl-relay-up").apply { isDaemon = true; start() }
    }

    /** Drops the upstream socket (the cellular network changed); the next [point] makes a new one. */
    @Synchronized
    fun clearUpstream() {
        closeUpstream()
        ingest = null
    }

    /** Closes both sockets at once; the threads end by themselves (they are daemons). */
    @Synchronized
    fun stop() {
        stopped = true
        closeUpstream()
        peer = null
        downstream.close()
    }

    private fun closeUpstream() {
        upstream?.close()
        upstream = null
    }

    private fun downLoop() {
        val p = DatagramPacket(ByteArray(MAX_DATAGRAM), MAX_DATAGRAM)
        while (!stopped) {
            p.setLength(MAX_DATAGRAM)
            try {
                downstream.receive(p)
            } catch (e: IOException) {
                if (downstream.isClosed) return
                continue
            }
            val from = p.address
            val up = upstream
            val to = ingest
            if (from == null || from != peer) {
                drop("not the paired camera")
                continue
            }
            if (up == null || to == null) {
                drop("no upstream (ingest not resolved or socket failed)")
                continue
            }
            peerAddress = p.socketAddress
            try {
                up.send(DatagramPacket(p.data, p.offset, p.length, to))
                upPackets.incrementAndGet()
                upBytes.addAndGet(p.length.toLong())
            } catch (e: IOException) {
                drop("send to ingest failed: ${e.javaClass.simpleName}")
            }
        }
    }

    private fun upLoop(s: DatagramSocket) {
        val p = DatagramPacket(ByteArray(MAX_DATAGRAM), MAX_DATAGRAM)
        while (!stopped && !s.isClosed) {
            p.setLength(MAX_DATAGRAM)
            try {
                s.receive(p)
            } catch (e: IOException) {
                if (s.isClosed) return
                continue
            }
            val back = peerAddress
            if (p.socketAddress != ingest) {
                drop("reply not from the ingest")
                continue
            }
            if (back == null) {
                drop("no camera address yet")
                continue
            }
            try {
                downstream.send(DatagramPacket(p.data, p.offset, p.length, back))
                downPackets.incrementAndGet()
                downBytes.addAndGet(p.length.toLong())
            } catch (e: IOException) {
                drop("send to camera failed: ${e.javaClass.simpleName}")
            }
        }
    }

    /** Counts a drop; logs the first of each reason and every 100th. */
    private fun drop(reason: String) {
        drops.incrementAndGet()
        val n = dropCounts.getOrPut(reason) { AtomicLong() }.incrementAndGet()
        if (n == 1L || n % 100 == 0L) log("relay drop: $reason (x$n)")
    }

    companion object {
        /** "v4" or "v6", for logs that must not hold the address. */
        fun family(a: InetAddress?): String = if (a?.address?.size == 16) "v6" else "v4"

        /** Bigger than any stream datagram (the protocol stays under the path MTU). */
        const val MAX_DATAGRAM = 2048
    }
}
