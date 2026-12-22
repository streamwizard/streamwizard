package com.streamwizard.irl.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import android.telephony.TelephonyManager
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The kinds of network (Wi-Fi, cellular, USB / Ethernet) the phone has validated right now, for the live view
 * before going live (SWIRL-318). A passive watch: it never requests a network, so the cellular
 * radio is not kept up while nobody streams.
 */
interface AvailableNetworks {
    /** Validated kinds; null (unknown) while not watching, for up to 0.5 s after start before the first callback, or when the watch could not start. */
    val kinds: StateFlow<Set<LinkKind>?>

    /**
     * No validated cellular network, but mobile data is switched on: Android parks cellular while
     * Wi-Fi carries the default ("Mobile data always active" off), and going live brings it up.
     */
    val cellularStandby: StateFlow<Boolean>

    /** Starts watching (idempotent). Main thread. */
    fun start()

    /** Stops watching (idempotent). Main thread. */
    fun stop()
}

/**
 * Validated networks by kind. Not thread-safe: the caller serialises the calls. Pure, so it is
 * unit tested.
 */
class ValidatedNetworks<N> {
    private val validated = mutableMapOf<N, LinkKind>()

    val kinds: Set<LinkKind> get() = validated.values.toSet()

    fun reset() = validated.clear()

    /** [kind] null: a transport the live view does not show (Bluetooth, ...). */
    fun onCapabilities(network: N, kind: LinkKind?, isValidated: Boolean) {
        if (kind != null && isValidated) validated[network] = kind else validated.remove(network)
    }

    fun onLost(network: N) {
        validated.remove(network)
    }
}

/**
 * [AvailableNetworks] over `ConnectivityManager.registerNetworkCallback` for non-VPN networks with
 * `NET_CAPABILITY_INTERNET`, like [AndroidNetworkMonitor] (needs ACCESS_NETWORK_STATE). The
 * callbacks run on a binder thread; [kinds] is a StateFlow, so the UI sees the latest value.
 */
class AndroidAvailableNetworks(
    context: Context,
    private val log: (String) -> Unit = { Log.w(TAG, it) },
) : AvailableNetworks {

    private val connectivity = context.applicationContext.getSystemService(ConnectivityManager::class.java)

    // Guarded by lock.
    private val networks = ValidatedNetworks<Network>()
    private val lock = Any()

    private val _kinds = MutableStateFlow<Set<LinkKind>?>(null)
    override val kinds: StateFlow<Set<LinkKind>?> = _kinds.asStateFlow()

    private val telephony = context.applicationContext.getSystemService(TelephonyManager::class.java)
    private val _standby = MutableStateFlow(false)
    override val cellularStandby: StateFlow<Boolean> = _standby.asStateFlow()

    // Written on the main thread under lock; callbacks of an older registration are dropped.
    @Volatile private var callback: ConnectivityManager.NetworkCallback? = null
    private val main = Handler(Looper.getMainLooper())

    override fun start() {
        if (callback != null) return
        val cb = object : ConnectivityManager.NetworkCallback() {
            // onAvailable is always followed by onCapabilitiesChanged.
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = update(this) {
                onCapabilities(network, caps.kind(), caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
            }

            override fun onLost(network: Network) = update(this) { onLost(network) }
        }
        // Unknown (plate hidden) until the first callback, so the rows do not flash "No network".
        synchronized(lock) {
            networks.reset()
            _kinds.value = null
            callback = cb
        }
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()
        try {
            checkNotNull(connectivity) { "no ConnectivityManager" }.registerNetworkCallback(request, cb)
            callback = cb
            // No matching network sends no callback at all: after the wait, still unknown means
            // none (SWIRL-445), so the plate and the No internet blocker show. A stale post (stop,
            // start again) finds another callback and does nothing.
            main.postDelayed({
                synchronized(lock) { if (callback === cb && _kinds.value == null) publish() }
            }, FIRST_CALLBACK_WAIT_MS)
        } catch (e: RuntimeException) {
            // SecurityException without the permission, TooManyRequestsException, no service.
            log("network callback not registered (${e.javaClass.simpleName}); networks unknown")
            _kinds.value = null
        }
    }

    override fun stop() {
        val cb = callback ?: return
        synchronized(lock) {
            callback = null
            _kinds.value = null
        }
        runCatching { connectivity?.unregisterNetworkCallback(cb) }
    }

    private fun update(from: ConnectivityManager.NetworkCallback, step: ValidatedNetworks<Network>.() -> Unit) {
        synchronized(lock) {
            // A callback already in flight when stop() unregistered must not touch the next watch.
            if (from !== callback) return
            networks.step()
            publish()
        }
    }

    // Under lock. isDataEnabled is read here, on network changes only: a mobile data switch with Wi-Fi
    // up sends no callback, so the row may lag until the screen shows again.
    private fun publish() {
        val k = networks.kinds
        _kinds.value = k
        _standby.value = LinkKind.CELLULAR !in k &&
            runCatching { telephony?.isDataEnabled == true }.getOrDefault(false)
    }

    private fun NetworkCapabilities.kind(): LinkKind? = when {
        hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> LinkKind.WIFI
        hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> LinkKind.CELLULAR
        hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> LinkKind.ETHERNET
        else -> null
    }

    private companion object {
        const val TAG = "SwirlNetwork"
        const val FIRST_CALLBACK_WAIT_MS = 500L
    }
}
