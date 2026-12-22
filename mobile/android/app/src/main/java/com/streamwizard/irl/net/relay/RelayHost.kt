package com.streamwizard.irl.net.relay

import android.system.ErrnoException
import android.system.OsConstants
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** The relay phone's cellular as [RelayHost] reports it. */
data class CellularInfo(val up: Boolean, val carrier: String = "", val signal: Int? = null)

/** What the relay mode screen shows. */
data class RelayHostState(
    /** A camera phone sent SETUP within [RelayHost.PEER_TIMEOUT_MS]. */
    val cameraConnected: Boolean = false,
    val status: RelayStatus = RelayStatus(cellularUp = false, forwarding = false, carrier = "", signal = null),
    /** Why the camera's ingest is not forwarded to (one of the PROBLEM_ lines), or null. */
    val problem: String? = null,
)

/**
 * The relay phone's side (SWIRL-72): a [RelayForwarder] on [dataPort] and the control socket on
 * [dataPort] + 1, both bound to [bindAddress] (the Wi-Fi Direct group owner's address). The first
 * SETUP from an address in [bindAddress]'s /24 makes that address the paired camera; SETUPs from
 * anyone else are ignored until it was silent for [PEER_TIMEOUT_MS], then forwarding stops. Each
 * SETUP gets a STATUS back at once. The ingest host is resolved by [resolve] (the app: on cellular)
 * on its own thread, one lookup at a time, and only a public address ([isPublic]) is used: the camera
 * must not point this phone at its own or a local network. Never logs an address.
 */
class RelayHost(
    private val bindAddress: InetAddress,
    dataPort: Int,
    /** The ingest host on cellular; throws or null when it does not resolve. */
    private val resolve: (String) -> InetAddress?,
    upstreamSocket: () -> DatagramSocket,
    private val cellular: () -> CellularInfo,
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** Which resolved ingest addresses may be used; a seam for loopback tests. */
    private val allowed: (InetAddress) -> Boolean = { isPublic(it) },
    /** Debug lines (the app: debug builds only); never an address. */
    private val log: (String) -> Unit = {},
) {
    private val forwarder: RelayForwarder
    private val control: DatagramSocket

    init {
        val data = DatagramSocket(InetSocketAddress(bindAddress, dataPort))
        control = try {
            DatagramSocket(InetSocketAddress(bindAddress, dataPort + 1)).apply { soTimeout = TICK_MS }
        } catch (e: Exception) {
            data.close()
            throw e
        }
        forwarder = RelayForwarder(data, upstreamSocket, log)
    }

    private val resolver = Executors.newSingleThreadExecutor { Thread(it, "swirl-relay-dns").apply { isDaemon = true } }

    /** A finished lookup, for the control thread to apply. */
    private val resolved = AtomicReference<Resolved?>(null)

    private val _state = MutableStateFlow(RelayHostState())
    val state: StateFlow<RelayHostState> = _state.asStateFlow()

    @Volatile private var stopped = false
    private var thread: Thread? = null

    // Control thread only.
    private var peer: InetAddress? = null
    private var lastSetupMs = 0L
    /** The ingest the forwarder points at ("" none). */
    private var host = ""
    private var port = 0

    /** The ingest the last SETUP asked for and a lookup in flight. */
    private var wantHost = ""
    private var wantPort = 0
    private var resolving = false

    /** Shown on the relay's screen; the last logged one, so a failing retry each second logs once. */
    private var problem: String? = null
    private var lastLog = ""

    fun start() {
        forwarder.start()
        thread = Thread({ loop() }, "swirl-relay-ctl").apply { isDaemon = true; start() }
    }

    /** The cellular network changed: the next SETUP points the forwarder over the new one. Any thread. */
    fun cellularChanged() {
        forwarder.clearUpstream()
    }

    /** Closes the sockets at once (the ports are free again); the threads end by themselves. Any thread. */
    fun stop() {
        stopped = true
        control.close()
        forwarder.stop()
        resolver.shutdownNow()
    }

    private fun loop() {
        val buf = ByteArray(RelayControl.MAX_SIZE + 1)
        val p = DatagramPacket(buf, buf.size)
        while (!stopped) {
            p.setLength(buf.size)
            val got = try {
                control.receive(p)
                true
            } catch (e: SocketTimeoutException) {
                false
            } catch (e: IOException) {
                if (control.isClosed) return
                false
            }
            if (got) onDatagram(p)
            applyResolved()
            if (peer != null && nowMs() - lastSetupMs > PEER_TIMEOUT_MS) {
                peer = null
                host = ""
                wantHost = ""
                problem = null
                lastLog = ""
                forwarder.point(null, null)
            }
            publish()
        }
    }

    private fun onDatagram(p: DatagramPacket) {
        val from = p.address ?: return
        val setup = RelayControl.decodeSetup(p.data, p.length) ?: return
        if (peer != null && from != peer) return
        if (peer == null && !sameSubnet(from, bindAddress)) return
        peer = from
        lastSetupMs = nowMs()
        val cell = cellular()
        when {
            !cell.up || setup.host.isEmpty() -> {
                forwarder.point(from, null)
                host = ""
                wantHost = ""
                problem = null
            }
            setup.host != host || setup.port != port || !forwarder.forwarding -> {
                // Another ingest: nothing more to the old one while the new one resolves.
                if (setup.host != host || setup.port != port) {
                    forwarder.point(from, null)
                    host = ""
                }
                wantHost = setup.host
                wantPort = setup.port
                lookup(setup.host, setup.port)
            }
        }
        val reply = RelayControl.encodeStatus(status(cell))
        runCatching { control.send(DatagramPacket(reply, reply.size, p.socketAddress)) }
    }

    /** Control thread: one lookup at a time; a SETUP meanwhile asks again when it is done. */
    private fun lookup(h: String, p: Int) {
        if (resolving) return
        resolving = true
        try {
            resolver.execute {
                val r = runCatching { resolve(h) }
                val a = r.getOrNull()
                resolved.set(
                    when {
                        a == null -> Resolved(h, p, null, PROBLEM_NO_DNS, "failed: ${r.exceptionOrNull()?.javaClass?.simpleName ?: "no address"}")
                        !allowed(a) -> Resolved(h, p, null, PROBLEM_NOT_PUBLIC, "refused: not public (${RelayForwarder.family(a)})")
                        else -> Resolved(h, p, InetSocketAddress(a, p), null, "ok (${RelayForwarder.family(a)})")
                    },
                )
            }
        } catch (e: RejectedExecutionException) {
            resolving = false
        }
    }

    /** Control thread: points the forwarder at a finished lookup that is still wanted. */
    private fun applyResolved() {
        val r = resolved.getAndSet(null) ?: return
        resolving = false
        val from = peer ?: return
        if (r.host != wantHost || r.port != wantPort || !cellular().up) return
        var why = r.problem
        var line = "relay ingest lookup ${r.outcome}"
        if (r.address != null) {
            val e = runCatching { forwarder.point(from, r.address) }.exceptionOrNull()
            if (e != null) {
                // EPERM: a VPN without bypass refuses a socket bound to mobile data (as SWIRL-210 on the camera).
                val vpn = isEperm(e)
                why = if (vpn) PROBLEM_VPN else PROBLEM_SOCKET
                line += ", upstream socket failed: ${e.javaClass.simpleName}${if (vpn) " (EPERM)" else ""}"
            }
        }
        if (why != null) forwarder.point(from, null)
        if (line != lastLog) log(line)
        lastLog = line
        problem = why
        host = if (why == null) r.host else ""
        port = r.port
    }

    private class Resolved(val host: String, val port: Int, val address: InetSocketAddress?, val problem: String?, val outcome: String)

    private fun status(cell: CellularInfo) = RelayStatus(
        cellularUp = cell.up,
        forwarding = forwarder.forwarding,
        carrier = cell.carrier,
        signal = cell.signal,
        upPackets = forwarder.upPackets.get(),
        upBytes = forwarder.upBytes.get(),
        downPackets = forwarder.downPackets.get(),
        downBytes = forwarder.downBytes.get(),
        drops = forwarder.drops.get(),
    )

    private fun publish() {
        _state.value = RelayHostState(cameraConnected = peer != null, status = status(cellular()), problem = problem)
    }

    companion object {
        /** Forwarding stops this long after the camera's last SETUP (it sends one a second). */
        const val PEER_TIMEOUT_MS = 5_000L

        const val PROBLEM_VPN = "A VPN on this phone blocks mobile data. Turn it off (e.g. Tailscale) or exclude StreamWizard in the VPN app."
        const val PROBLEM_NO_DNS = "The ingest name did not resolve."
        const val PROBLEM_NOT_PUBLIC = "The camera's ingest is a local address; mobile data cannot reach it."
        const val PROBLEM_SOCKET = "Mobile data socket failed."
        private const val TICK_MS = 500

        /**
         * An address the relay may forward to: not loopback, any-local (0.0.0.0/8), link-local,
         * site-local (10/8, 172.16/12, 192.168/16, fec0::/10), IPv6 ULA (fc00::/7), multicast or
         * 255.255.255.255.
         */
        fun isPublic(a: InetAddress): Boolean {
            val b = a.address
            val v4 = b.size == 4
            // NAT64 (64:ff9b::/96): the IPv4 address inside counts.
            if (!v4 && b.copyOfRange(0, 12).contentEquals(NAT64_PREFIX)) return isPublic(InetAddress.getByAddress(b.copyOfRange(12, 16)))
            return !(
                a.isLoopbackAddress || a.isAnyLocalAddress || a.isLinkLocalAddress || a.isSiteLocalAddress || a.isMulticastAddress ||
                    (v4 && b[0].toInt() == 0) ||
                    // 100.64.0.0/10: carrier-grade NAT, the carrier's own network.
                    (v4 && b[0].toInt() == 100 && (b[1].toInt() and 0xC0) == 64) ||
                    (v4 && b.all { it == 0xFF.toByte() }) ||
                    (!v4 && (b[0].toInt() and 0xFE) == 0xFC)
                )
        }

        private val NAT64_PREFIX = byteArrayOf(0, 0x64, 0xFF.toByte(), 0x9B.toByte(), 0, 0, 0, 0, 0, 0, 0, 0)

        /** EPERM from a socket bind: a VPN without bypass (as SWIRL-210 on the camera). Text first: the errno check needs Android. */
        fun isEperm(e: Throwable): Boolean =
            e.message?.contains("EPERM") == true || (e.cause as? ErrnoException)?.errno == OsConstants.EPERM

        /** Same IPv4 /24 (the Wi-Fi Direct group is 192.168.49.0/24); IPv6 never pairs. */
        fun sameSubnet(a: InetAddress, b: InetAddress): Boolean {
            val x = a.address
            val y = b.address
            return x.size == 4 && y.size == 4 && x[0] == y[0] && x[1] == y[1] && x[2] == y[2]
        }
    }
}
