package com.streamwizard.irl.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.util.Log
import com.streamwizard.irl.media.CaptureClock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Whether the phone has a network that can carry the stream (SWIRL-132, SWIRL-273): a non-VPN
 * network with `NET_CAPABILITY_INTERNET` and `NET_CAPABILITY_VALIDATED`. [sinceUs] (capture clock,
 * BOOTTIME µs) is when the set of such networks last changed, so "usable for 3 s" restarts on
 * every switch of network (Wi-Fi to cellular) and on every loss of validation.
 */
data class NetworkStatus(val usable: Boolean, val sinceUs: Long)

/** The phone's networks as [NetworkStatus]; started and stopped with a stream. */
interface NetworkMonitor {
    val status: StateFlow<NetworkStatus>

    /** Starts watching (idempotent). Main thread. */
    fun start()

    /** Stops watching (idempotent). Main thread. */
    fun stop()
}

/** A network that is always usable (since time 0): for tests and as a fallback. */
class AlwaysUsableNetwork : NetworkMonitor {
    override val status: StateFlow<NetworkStatus> = MutableStateFlow(NetworkStatus(usable = true, sinceUs = 0)).asStateFlow()

    override fun start() = Unit

    override fun stop() = Unit
}

/**
 * Usability of the phone's own networks (SWIRL-273): [status] is usable while at least one tracked
 * network is validated; [NetworkStatus.sinceUs] moves whenever that set of validated networks
 * changes (a network gained, lost, or validated or not), so "usable for 3 s" restarts on every
 * switch. Not thread-safe: the caller serialises the calls. Pure, so it is unit tested.
 */
class UsableNetworks<N>(private val clockUs: () -> Long) {
    private val validated = mutableSetOf<N>()

    var status = NetworkStatus(usable = false, sinceUs = clockUs())
        private set

    fun reset() {
        validated.clear()
        status = NetworkStatus(usable = false, sinceUs = clockUs())
    }

    fun onCapabilities(network: N, isValidated: Boolean) =
        change(if (isValidated) validated.add(network) else validated.remove(network))

    fun onLost(network: N) = change(validated.remove(network))

    private fun change(changed: Boolean) {
        if (changed) status = NetworkStatus(validated.isNotEmpty(), clockUs())
    }
}

/**
 * [NetworkMonitor] over `ConnectivityManager.registerNetworkCallback` for every network with
 * `NET_CAPABILITY_INTERNET` that is not a VPN (needs ACCESS_NETWORK_STATE). Not the default
 * network: with a VPN on (Tailscale on the S24, SWIRL-273) the app's default network is the VPN,
 * which stays connected and validated while Wi-Fi and cellular are gone. The callbacks run on a
 * ConnectivityService binder thread; [status] is a StateFlow, so readers on other threads see the
 * latest value. Capability updates that change no network's validation (signal strength,
 * bandwidth) do not touch [NetworkStatus.sinceUs].
 *
 * If the callback cannot be registered, the network counts as usable from then on, so session
 * recovery still works, only without the outage guard.
 */
class AndroidNetworkMonitor(
    context: Context,
    private val clockUs: () -> Long = CaptureClock::nowUs,
    private val log: (String) -> Unit = { Log.w(TAG, it) },
) : NetworkMonitor {

    private val connectivity = context.applicationContext.getSystemService(ConnectivityManager::class.java)

    // Guarded by lock.
    private val networks = UsableNetworks<Network>(clockUs)
    private val lock = Any()

    private val _status = MutableStateFlow(networks.status)
    override val status: StateFlow<NetworkStatus> = _status.asStateFlow()

    // Main thread only.
    private var callback: ConnectivityManager.NetworkCallback? = null

    override fun start() {
        if (callback != null) return
        val cb = object : ConnectivityManager.NetworkCallback() {
            // onAvailable is always followed by onCapabilitiesChanged.
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                update { onCapabilities(network, caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) }

            override fun onLost(network: Network) = update { onLost(network) }
        }
        update { reset() }
        // The builder's defaults already ask for NOT_VPN (and NOT_RESTRICTED, TRUSTED).
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()
        try {
            checkNotNull(connectivity) { "no ConnectivityManager" }.registerNetworkCallback(request, cb)
            callback = cb
        } catch (e: RuntimeException) {
            // SecurityException without the permission, TooManyRequestsException, no service.
            log("network callback not registered (${e.javaClass.simpleName}); the network counts as usable")
            _status.value = NetworkStatus(usable = true, sinceUs = clockUs())
        }
    }

    override fun stop() {
        val cb = callback ?: return
        callback = null
        runCatching { connectivity?.unregisterNetworkCallback(cb) }
    }

    private fun update(step: UsableNetworks<Network>.() -> Unit) {
        synchronized(lock) {
            networks.step()
            _status.value = networks.status
        }
    }

    private companion object {
        const val TAG = "SwirlNetwork"
    }
}

/**
 * One-shot form of [AndroidNetworkMonitor]'s rule: some non-VPN network has validated internet.
 * Not the default network, for the same VPN reason. True when it cannot be checked.
 */
@Suppress("DEPRECATION") // allNetworks: a callback would be needed for one answer.
fun hasUsableNetwork(context: Context): Boolean {
    val cm = context.getSystemService(ConnectivityManager::class.java) ?: return true
    return try {
        cm.allNetworks.any { network ->
            cm.getNetworkCapabilities(network)?.let { caps ->
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
                    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            } == true
        }
    } catch (e: SecurityException) {
        true
    }
}
