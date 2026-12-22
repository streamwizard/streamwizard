package com.streamwizard.irl.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress

/**
 * [PeerLink] over a passive Wi-Fi NetworkCallback (never requests a network): the query goes to
 * the Wi-Fi network's IPv4 default gateway on [HotspotPeer.PORT], from a socket bound to that
 * network, and only a reply from that gateway and port counts.
 */
class AndroidPeerLink(context: Context, private val timeoutMs: Int = TIMEOUT_MS) : PeerLink {
    private val connectivity = context.applicationContext.getSystemService(ConnectivityManager::class.java)

    // All guarded by lock; callbacks run on a binder thread, queries on IO.
    private val lock = Any()
    private val gateways = mutableMapOf<Network, InetAddress?>()
    private var current: Pair<Network, InetAddress>? = null
    private var generation = 0
    private var callback: ConnectivityManager.NetworkCallback? = null

    override fun open() {
        if (synchronized(lock) { callback != null }) return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) = update(this) {
                gateways[network] = defaultGateway(lp)
            }

            override fun onLost(network: Network) = update(this) { gateways.remove(network) }
        }
        synchronized(lock) { callback = cb }
        val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
        // No service or too many callbacks: no Wi-Fi seen, the rows stay plain.
        val ok = connectivity != null && runCatching { connectivity.registerNetworkCallback(request, cb) }.isSuccess
        if (!ok) synchronized(lock) { callback = null }
    }

    override fun close() {
        val cb = synchronized(lock) {
            val cb = callback ?: return
            callback = null
            gateways.clear()
            current = null
            cb
        }
        runCatching { connectivity?.unregisterNetworkCallback(cb) }
    }

    override fun gateway(): Int? = synchronized(lock) { if (current != null) generation else null }

    override fun ask(generation: Int): PeerRadio? {
        val (network, gateway) = synchronized(lock) { current.takeIf { generation == this.generation } } ?: return null
        return try {
            DatagramSocket().use { socket ->
                network.bindSocket(socket)
                socket.soTimeout = timeoutMs
                val req = HotspotPeer.request()
                socket.send(DatagramPacket(req, req.size, gateway, HotspotPeer.PORT))
                val buf = ByteArray(HotspotPeer.MAX_PACKET + 1)
                val reply = DatagramPacket(buf, buf.size)
                socket.receive(reply)
                if (reply.address != gateway || reply.port != HotspotPeer.PORT) null
                else HotspotPeer.parseResponse(buf, reply.length)
            }
        } catch (e: IOException) {
            null // timeout or no route: a miss
        }
    }

    private fun update(from: ConnectivityManager.NetworkCallback, step: () -> Unit) = synchronized(lock) {
        // A callback in flight after close() must not refill the map.
        if (from !== callback) return@synchronized
        step()
        val next = gateways.entries.firstOrNull { it.value != null }?.let { it.key to it.value!! }
        if (next != current) {
            current = next
            generation++
        }
    }

    private fun defaultGateway(lp: LinkProperties): InetAddress? =
        lp.routes.firstNotNullOfOrNull { r -> r.gateway?.takeIf { r.isDefaultRoute && it is Inet4Address && !it.isAnyLocalAddress } }

    private companion object {
        const val TIMEOUT_MS = 500
    }
}
