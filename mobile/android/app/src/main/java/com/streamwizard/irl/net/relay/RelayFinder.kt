package com.streamwizard.irl.net.relay

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.wifi.WpsInfo
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pManager
import android.net.wifi.p2p.nsd.WifiP2pDnsSdServiceRequest
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.streamwizard.irl.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A relay phone found over Wi-Fi Direct service discovery. [address] is its Wi-Fi Direct device address. */
data class RelayPhone(val name: String, val address: String, val dataPort: Int)

/**
 * The camera phone's Wi-Fi Direct side (SWIRL-72): [find] lists nearby relay phones (DNS-SD
 * [SERVICE_TYPE]), [connect] joins one's group as a client (group owner intent 0; the relay phone
 * shows Android's own invitation, which is the pairing), and once the group is formed the
 * [client] talks to the group owner's address. Main thread. Needs [permissions].
 */
class RelayFinder(context: Context, val client: RelayClient) {
    private val app = context.applicationContext
    private val manager: WifiP2pManager? = app.getSystemService(WifiP2pManager::class.java)
    private var channel: WifiP2pManager.Channel? = null
    private var receiver: BroadcastReceiver? = null
    private val main = Handler(Looper.getMainLooper())

    /** A declined or unanswered invitation: back to not connected. */
    private val acceptTimeout = Runnable {
        if (wanted != null && !client.connected.value) giveUp("Not accepted on the relay phone.")
    }

    /** The user picked a relay: only then a formed group counts as ours. */
    private var wanted: RelayPhone? = null

    private val _found = MutableStateFlow<List<RelayPhone>>(emptyList())
    val found: StateFlow<List<RelayPhone>> = _found.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)

    /** A short line for the row: searching, connecting, or what failed; null: nothing to say. */
    val message: StateFlow<String?> = _message.asStateFlow()

    /** The relay phone picked last ([connect]), until [disconnect]. */
    val picked: RelayPhone? get() = wanted

    @SuppressLint("MissingPermission") // granted() is checked first
    fun find() {
        val m = manager ?: return say("This phone has no Wi-Fi Direct.")
        if (!granted(app)) return say("Allow nearby devices first.")
        if (locationOff(app)) return say(LOCATION_OFF)
        val ch = channel(m)
        _found.value = emptyList()
        // A request for one service type asks for PTR records only: the relay arrives at the service
        // listener (type + device), never at a TXT listener. Its data port is the fixed one.
        m.setDnsSdResponseListeners(ch, { _, type, device -> found(type, device) }, null)
        say("Searching…")
        m.clearServiceRequests(ch, null)
        m.addServiceRequest(ch, WifiP2pDnsSdServiceRequest.newInstance(SERVICE_TYPE), null)
        m.discoverServices(ch, listener(onFail = "Search failed. Is Wi-Fi on?"))
    }

    /** One DNS-SD answer: a relay is listed, anything else is dropped with a debug line. */
    private fun found(type: String?, device: WifiP2pDevice?) {
        // The relay is another phone: its answer is checked like any input. Never logs its MAC.
        val address = device?.deviceAddress
        val why = dropReason(type, address)
        if (why != null || address == null) {
            if (BuildConfig.DEBUG) Log.d(TAG, "relay search: answer dropped: $why (type ${type?.take(MAX_NAME)})")
            return
        }
        val name = device.deviceName?.take(MAX_NAME)?.ifBlank { null } ?: "Phone"
        val phone = RelayPhone(name, address, RelayClient.DATA_PORT)
        if (BuildConfig.DEBUG) Log.d(TAG, "relay search: answer listed")
        _found.value = _found.value.filter { it.address != address } + phone
    }

    @SuppressLint("MissingPermission") // granted() is checked first
    fun connect(phone: RelayPhone) {
        val m = manager ?: return
        if (!granted(app)) return say("Allow nearby devices first.")
        val ch = channel(m)
        wanted = phone
        watchConnection(m, ch)
        val config = WifiP2pConfig().apply {
            deviceAddress = phone.address
            // The relay phone stays the group owner (192.168.49.1); this phone joins.
            groupOwnerIntent = 0
            wps.setup = WpsInfo.PBC
        }
        say("Accept on the relay phone…")
        m.connect(ch, config, object : WifiP2pManager.ActionListener {
            override fun onSuccess() = Unit

            override fun onFailure(reason: Int) {
                Log.w(TAG, "wifi direct connect failed: $reason")
                // Most often the relay left Android's peer list (search ended minutes ago): list again.
                _found.value = emptyList()
                giveUp("Could not connect. Search again.")
            }
        })
        // A declined or unanswered invitation tells this phone nothing: give up after a while.
        main.removeCallbacks(acceptTimeout)
        main.postDelayed(acceptTimeout, ACCEPT_TIMEOUT_MS)
    }

    fun disconnect() {
        giveUp(null)
        val m = manager ?: return
        val ch = channel ?: return
        channel = null
        m.clearServiceRequests(ch, null)
        m.removeGroup(ch, closeAfter(ch))
    }

    /** Back to not connected: no pick, no receiver, no pending invitation, the client stopped. */
    private fun giveUp(text: String?) {
        main.removeCallbacks(acceptTimeout)
        val wasPending = wanted != null && !client.connected.value
        wanted = null
        client.disconnect()
        receiver?.let { runCatching { app.unregisterReceiver(it) } }
        receiver = null
        val ch = channel
        if (wasPending && ch != null) manager?.cancelConnect(ch, null)
        say(text)
    }

    private fun watchConnection(m: WifiP2pManager, ch: WifiP2pManager.Channel) {
        if (receiver != null) return
        val r = object : BroadcastReceiver() {
            @SuppressLint("MissingPermission") // only registered after granted()
            override fun onReceive(context: Context, intent: Intent) {
                m.requestConnectionInfo(ch) { info ->
                    val phone = wanted ?: return@requestConnectionInfo
                    val go = info?.groupOwnerAddress
                    if (info?.groupFormed == true && !info.isGroupOwner && go != null) {
                        // Only the picked phone's group: another group this phone is in is not the relay.
                        m.requestGroupInfo(ch) { group ->
                            if (wanted != phone || !group?.owner?.deviceAddress.equals(phone.address, ignoreCase = true)) return@requestGroupInfo
                            main.removeCallbacks(acceptTimeout)
                            client.connect(go, phone.dataPort)
                            say(null)
                        }
                    } else if (client.connected.value) {
                        giveUp("Relay phone disconnected.")
                    }
                }
            }
        }
        // The broadcast is sticky: the current state arrives at once.
        ContextCompat.registerReceiver(app, r, IntentFilter(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = r
    }

    private fun channel(m: WifiP2pManager): WifiP2pManager.Channel {
        channel?.let { return it }
        lateinit var c: WifiP2pManager.Channel
        // A late disconnect of a closed channel must not clear a newer one.
        c = m.initialize(app, Looper.getMainLooper()) { if (channel === c) channel = null }
        channel = c
        return c
    }

    /** Closes [ch] once [WifiP2pManager] answered (API 27+; before, it ends with the process). */
    private fun closeAfter(ch: WifiP2pManager.Channel) = object : WifiP2pManager.ActionListener {
        override fun onSuccess() = closeChannel(ch)

        override fun onFailure(reason: Int) = closeChannel(ch)
    }

    private fun listener(onFail: String) = object : WifiP2pManager.ActionListener {
        override fun onSuccess() = Unit

        override fun onFailure(reason: Int) {
            Log.w(TAG, "wifi direct action failed: $reason")
            say(onFail)
        }
    }

    fun say(text: String?) {
        _message.value = text
    }

    companion object {
        private const val TAG = "SwirlRelay"

        /** The relay phones' DNS-SD service type and its TXT key for the data port. */
        const val SERVICE_TYPE = "_swlrelay._udp"
        const val TXT_PORT = "port"

        /** Why a DNS-SD answer is no relay, or null: it is one. [type] is the PTR's registration type. */
        internal fun dropReason(type: String?, address: String?): String? = when {
            address.isNullOrBlank() -> "no device address"
            type == null -> "no service type"
            !type.contains(SERVICE_TYPE, ignoreCase = true) -> "other service type"
            else -> null
        }
        private const val MAX_NAME = 32

        private const val ACCEPT_TIMEOUT_MS = 60_000L

        /** The permission was refused, or only approximate location was given (Android 12). */
        const val NOT_GRANTED = "Allow nearby devices (precise location before Android 13)."

        /** [locationOff]'s line, for both screens. */
        const val LOCATION_OFF = "Turn on Location: Wi-Fi Direct needs it on this Android version."

        /** Wi-Fi Direct needs NEARBY_WIFI_DEVICES from Android 13, fine location before. */
        private val required = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.NEARBY_WIFI_DEVICES else Manifest.permission.ACCESS_FINE_LOCATION

        /** What to ask for: Android 12 ignores fine location asked for without coarse. */
        val permissions: Array<String> = if (Build.VERSION.SDK_INT >= 33) {
            arrayOf(Manifest.permission.NEARBY_WIFI_DEVICES)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        }

        fun granted(context: Context): Boolean = ContextCompat.checkSelfPermission(context, required) == PackageManager.PERMISSION_GRANTED

        /** Before Android 13, Wi-Fi Direct discovery quietly finds nothing while Location is off. */
        fun locationOff(context: Context): Boolean = Build.VERSION.SDK_INT < 33 &&
            context.getSystemService(LocationManager::class.java)?.let { !LocationManagerCompat.isLocationEnabled(it) } == true

        fun closeChannel(ch: WifiP2pManager.Channel) {
            if (Build.VERSION.SDK_INT >= 27) runCatching { ch.close() }
        }
    }
}
