package com.streamwizard.irl.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Log
import java.io.IOException
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * [NetworkSource] over `ConnectivityManager.requestNetwork` (needs CHANGE_NETWORK_STATE). A
 * capability change of the same network reports it again as available (the manager ignores a
 * handle it has).
 */
class AndroidNetworkSource(context: Context) : NetworkSource {
    private val connectivity = context.applicationContext.getSystemService(ConnectivityManager::class.java)

    /** The networks the requests reported, by handle, for [canBind]. */
    private val known = ConcurrentHashMap<Long, Network>()

    override fun request(transport: LinkTransport, events: NetworkEvents): Any? {
        val cm = connectivity ?: return null
        // RELAY is no Android network: RelayNetworkSource serves it (SWIRL-72).
        val type = transport.android() ?: return null
        val request = NetworkRequest.Builder()
            .addTransportType(type)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                known[network.networkHandle] = network
                events.onAvailable(network.networkHandle)
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                known[network.networkHandle] = network
                events.onAvailable(network.networkHandle)
            }

            override fun onLost(network: Network) {
                known.remove(network.networkHandle)
                events.onLost(network.networkHandle)
            }
        }
        return try {
            cm.requestNetwork(request, callback)
            callback
        } catch (e: RuntimeException) {
            // SecurityException without CHANGE_NETWORK_STATE, TooManyRequestsException.
            Log.w(TAG, "requestNetwork(${transport.kind.label}) failed: ${e.javaClass.simpleName}")
            null
        }
    }

    override fun watchVpn(onChange: () -> Unit): Any? {
        val cm = connectivity ?: return null
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_VPN)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            // A split-route VPN may not claim INTERNET.
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = onChange()

            // Split-tunnelling edits change the VPN's uid ranges.
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = onChange()

            override fun onLost(network: Network) = onChange()
        }
        return try {
            cm.registerNetworkCallback(request, callback)
            callback
        } catch (e: RuntimeException) {
            Log.w(TAG, "registerNetworkCallback(vpn) failed: ${e.javaClass.simpleName}")
            null
        }
    }

    override fun canBind(handle: Long): Boolean {
        // Network.fromNetworkHandle needs API 28; the requests give us the Network.
        val network = known[handle] ?: return true
        return try {
            DatagramSocket().use { network.bindSocket(it) }
            true
        } catch (e: IOException) {
            // Only EPERM is the VPN; any other failure (network gone) is not.
            (e.cause as? ErrnoException)?.errno != OsConstants.EPERM
        }
    }

    override fun release(token: Any) {
        connectivity?.unregisterNetworkCallback(token as ConnectivityManager.NetworkCallback)
    }

    override fun defaultTransport(): LinkTransport? {
        val cm = connectivity ?: return null
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return null
        return LinkTransport.entries.firstOrNull { t -> t.android()?.let(caps::hasTransport) == true }
    }

    override fun pingNetwork(handle: Long): PingNetwork? = known[handle]?.let(::AndroidPingNetwork)

    private fun LinkTransport.android(): Int? = when (this) {
        LinkTransport.WIFI -> NetworkCapabilities.TRANSPORT_WIFI
        LinkTransport.CELLULAR -> NetworkCapabilities.TRANSPORT_CELLULAR
        LinkTransport.ETHERNET -> NetworkCapabilities.TRANSPORT_ETHERNET
        LinkTransport.RELAY -> null
    }

    private companion object {
        const val TAG = "SwirlLinks"
    }
}

/**
 * Region pings on [network] (SWIRL-314). A bind a VPN refuses leaves the socket on the default
 * network, as the first link falls back to unbound; DNS falls back the same way.
 */
private class AndroidPingNetwork(private val network: Network) : PingNetwork {
    override fun resolve(host: String): InetAddress = try {
        network.getByName(host)
    } catch (e: IOException) {
        InetAddress.getByName(host)
    }

    override fun socket(): DatagramSocket = DatagramSocket().also { socket ->
        try {
            network.bindSocket(socket)
        } catch (e: IOException) {
            Log.w("SwirlLinks", "region ping: bind refused (${e.javaClass.simpleName}); default network")
        }
    }
}
