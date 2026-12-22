package com.streamwizard.irl.ui.screens

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat

/**
 * Battery level (%) and battery temperature (tenths of °C), as the battery broadcast gives them,
 * and the phone's thermal status (`PowerManager.THERMAL_STATUS_*`) read at the same moment.
 */
data class BatteryInfo(val percent: Int, val tenthsC: Int, val thermalStatus: Int = PowerManager.THERMAL_STATUS_NONE)

/**
 * The phone's Wi-Fi and cellular networks while the caller is composed (SWIRL-290): a network
 * callback on the main thread, unregistered on dispose. Listens only; requests no network.
 */
@Composable
fun rememberNetworksSeen(): Collection<NetworkSeen> {
    val context = LocalContext.current
    val seen = remember { mutableStateMapOf<Network, NetworkSeen>() }
    DisposableEffect(context) {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                val transport = when {
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> HomeTransport.WIFI
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> HomeTransport.CELLULAR
                    else -> null
                }
                if (transport == null) {
                    seen.remove(network)
                } else {
                    seen[network] = NetworkSeen(transport, caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
                }
            }

            override fun onLost(network: Network) {
                seen.remove(network)
            }
        }
        // The default request: internet-capable, not VPN (the Tailscale VPN is not a link).
        val registered = runCatching {
            cm.registerNetworkCallback(NetworkRequest.Builder().build(), callback, Handler(Looper.getMainLooper()))
        }.isSuccess
        onDispose {
            if (registered) runCatching { cm.unregisterNetworkCallback(callback) }
            seen.clear()
        }
    }
    return seen.values
}

/** Battery level and temperature while the caller is composed; null until the first broadcast. */
@Composable
fun rememberBattery(): State<BatteryInfo?> {
    val context = LocalContext.current
    val info = remember { mutableStateOf<BatteryInfo?>(null) }
    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                info.value = batteryInfo(c, intent)
            }
        }
        // ACTION_BATTERY_CHANGED is sticky: the current value arrives at once.
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(Intent.ACTION_BATTERY_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )?.let { info.value = batteryInfo(context, it) }
        onDispose { context.unregisterReceiver(receiver) }
    }
    return info
}

// shortcut: the thermal status is read only when the battery broadcast comes (a temperature or level change); add a thermal listener if Home must react faster.
private fun batteryInfo(context: Context, intent: Intent): BatteryInfo? {
    val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
    val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
    if (level < 0 || scale <= 0) return null
    val thermal = if (Build.VERSION.SDK_INT >= 29) {
        context.getSystemService(PowerManager::class.java)?.currentThermalStatus ?: PowerManager.THERMAL_STATUS_NONE
    } else {
        PowerManager.THERMAL_STATUS_NONE
    }
    return BatteryInfo(level * 100 / scale, intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0), thermal)
}
