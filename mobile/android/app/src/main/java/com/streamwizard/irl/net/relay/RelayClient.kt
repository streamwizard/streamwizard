package com.streamwizard.irl.net.relay

import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.NetworkEvents
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The camera phone's side of the relay (SWIRL-72): while Wi-Fi Direct has it [connect]ed to a
 * relay phone, it sends a SETUP with the ingest ([route]) every [intervalMs] to the relay's control
 * port and reads its STATUS back. The relay link is available ([watch] gets `onAvailable(HANDLE)`)
 * while a fresh STATUS says the relay's cellular is up; `onLost` when that ends or on [disconnect].
 * The link itself sends to [route]'s answer: the relay's data port, from an unbound socket.
 * Never logs an address.
 */
class RelayClient(
    private val socketFactory: () -> DatagramSocket = { DatagramSocket() },
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val intervalMs: Long = INTERVAL_MS,
) {
    private val _status = MutableStateFlow<RelayStatus?>(null)

    /** The relay's last STATUS while connected and fresh; null otherwise. */
    val status: StateFlow<RelayStatus?> = _status.asStateFlow()

    private val _connected = MutableStateFlow(false)

    /** Wi-Fi Direct has a relay phone ([connect] until [disconnect]). */
    val connected: StateFlow<Boolean> = _connected.asStateFlow()

    private val watchers = CopyOnWriteArrayList<NetworkEvents>()

    @Volatile private var control: InetSocketAddress? = null

    /** The relay's data address, kept after [disconnect] so a link spec made in a race still points there. */
    @Volatile private var data: IngestEndpoint? = null

    @Volatile private var ingest: IngestEndpoint? = null

    @Volatile private var available = false

    /** Guards [available] and the calls to [watchers]; not `this` ([disconnect] joins the loop that takes it). */
    private val availability = Any()

    @Volatile private var socket: DatagramSocket? = null
    private var thread: Thread? = null

    /** Wi-Fi Direct formed a group with the relay at [address] (the group owner). Main thread. */
    @Synchronized
    fun connect(address: InetAddress, dataPort: Int) {
        val c = InetSocketAddress(address, dataPort + 1)
        if (c == control && thread != null) return
        disconnect()
        val host = address.hostAddress ?: return
        val s = runCatching { socketFactory().apply { soTimeout = RECEIVE_TIMEOUT_MS } }.getOrNull() ?: return
        data = IngestEndpoint(host, dataPort)
        control = c
        socket = s
        _connected.value = true
        thread = Thread({ loop(s, c) }, "swirl-relay-client").apply { isDaemon = true; start() }
    }

    @Synchronized
    fun disconnect() {
        control = null
        socket?.close()
        socket = null
        thread?.join(JOIN_MS)
        thread = null
        _connected.value = false
        _status.value = null
        setAvailable(false)
    }

    /**
     * The relay link sends to [ingest] in the end: the relay is told (SETUP) and the address the
     * link sends to is returned (the relay's data port), or null before any relay was connected.
     * Null [ingest]: no stream any more, the relay stops forwarding (SETUPs ask for status only).
     */
    fun route(ingest: IngestEndpoint?): IngestEndpoint? {
        if (this.ingest != ingest) {
            this.ingest = ingest
            // Now, not up to a second later: the link's first datagrams follow at once. Only for a
            // new ingest (LinkManager's executor); null comes from release() on the main thread,
            // where a send throws NetworkOnMainThreadException: the loop's next SETUP tells the relay.
            val s = socket
            val c = control
            if (ingest != null && s != null && c != null) sendSetup(s, c)
        }
        return data
    }

    /** [events] hears of the relay link from now on (at once when it is available). Returns the token for [unwatch]. */
    fun watch(events: NetworkEvents): Any = synchronized(availability) {
        watchers += events
        if (available) events.onAvailable(HANDLE)
        Token(events)
    }

    /** False when [token] is not one of [watch]'s. */
    fun unwatch(token: Any): Boolean {
        val t = token as? Token ?: return false
        watchers -= t.events
        return true
    }

    private fun loop(s: DatagramSocket, c: InetSocketAddress) {
        val buf = ByteArray(RelayControl.MAX_SIZE + 1)
        val p = DatagramPacket(buf, buf.size)
        var lastSent = 0L
        var lastStatus = 0L
        while (!s.isClosed) {
            if (nowMs() - lastSent >= intervalMs) {
                sendSetup(s, c)
                lastSent = nowMs()
            }
            p.setLength(buf.size)
            try {
                s.receive(p)
                // Only the relay's control port; anything else on this socket is ignored.
                val st = if (p.socketAddress == c) RelayControl.decodeStatus(p.data, p.length) else null
                if (st != null) {
                    lastStatus = nowMs()
                    _status.value = st
                }
            } catch (e: IOException) {
                if (s.isClosed) break
            }
            val fresh = lastStatus != 0L && nowMs() - lastStatus <= STALE_MS
            if (!fresh) _status.value = null
            setAvailable(fresh && _status.value?.cellularUp == true)
        }
    }

    private fun sendSetup(s: DatagramSocket, c: InetSocketAddress) {
        val i = ingest
        val b = RelayControl.encodeSetup(RelaySetup(i?.host ?: "", i?.port ?: 0))
        try {
            s.send(DatagramPacket(b, b.size, c))
        } catch (e: IOException) {
            // Next interval again.
        } catch (e: IllegalArgumentException) {
            // A host the format refuses is never sent.
        }
    }

    /** Under the same lock as [watch]: a new watcher never hears onLost before its onAvailable. */
    private fun setAvailable(on: Boolean) {
        synchronized(availability) {
            if (available == on) return
            available = on
            for (w in watchers) if (on) w.onAvailable(HANDLE) else w.onLost(HANDLE)
        }
    }

    private class Token(val events: NetworkEvents)

    companion object {
        /** The relay link's "network handle": 0, its socket is unbound (the Wi-Fi Direct group is no Android Network). */
        const val HANDLE = 0L

        /** The relay's data port (its control port is the next one); also in its DNS-SD TXT record. */
        const val DATA_PORT = 47820

        const val INTERVAL_MS = 1_000L

        /** No STATUS for this long: the relay link is gone. */
        const val STALE_MS = 3_000L

        private const val RECEIVE_TIMEOUT_MS = 200
        private const val JOIN_MS = 1_000L
    }
}
