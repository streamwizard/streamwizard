package com.streamwizard.irl.diagnostics

import android.Manifest
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.telephony.TelephonyManager
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.streamwizard.irl.net.AndroidCarrierReader
import com.streamwizard.irl.net.relay.RelayService
import com.streamwizard.irl.stream.HotspotHelperService
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The snapshot parts of a diagnostics send (SWIRL-497), read when the confirm screen opens. No
 * network names (SSIDs), no IP or MAC addresses, no phone numbers or SIM ids. Every line still
 * goes through the redaction in [DiagnosticsBundleBuilder].
 */
internal object DeviceSnapshots {
    /** Android's reasons for the last 10 exits (Android 11+), newest first; null before Android 11. Trace streams are not read. */
    fun exitReasons(context: Context): List<String>? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val am = context.getSystemService(ActivityManager::class.java) ?: return null
        val list = runCatching { am.getHistoricalProcessExitReasons(context.packageName, 0, 10) }.getOrDefault(emptyList())
        if (list.isEmpty()) return listOf("no exits recorded")
        return list.map { e ->
            "${time(e.timestamp)} ${reasonName(e.reason)}, importance ${e.importance}, status ${e.status}" +
                (e.description?.let { ", $it" } ?: "")
        }
    }

    fun phoneState(context: Context): List<String> = buildList {
        val battery = context.getSystemService(BatteryManager::class.java)
        val power = context.getSystemService(PowerManager::class.java)
        if (battery != null) {
            add("battery: ${battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)} %, charging ${yes(battery.isCharging)}")
        }
        if (power != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) add("thermal status: ${thermalName(power.currentThermalStatus)}")
            add("power saver: ${yes(power.isPowerSaveMode)}")
            add("battery optimisation off for the app: ${yes(power.isIgnoringBatteryOptimizations(context.packageName))}")
        }
        val files = context.filesDir
        add("free storage: ${files.usableSpace / MIB} MiB of ${files.totalSpace / MIB} MiB")
        context.getSystemService(ActivityManager::class.java)?.let { am ->
            val m = ActivityManager.MemoryInfo().also(am::getMemoryInfo)
            add("memory: ${m.availMem / MIB} MiB free of ${m.totalMem / MIB} MiB, low ${yes(m.lowMemory)}")
        }
        for (p in permissions()) {
            val granted = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED
            add("permission ${p.removePrefix("android.permission.")}: ${if (granted) "granted" else "not granted"}")
        }
    }

    fun networks(context: Context): List<String> = buildList {
        context.getSystemService(TelephonyManager::class.java)?.let { tm ->
            @Suppress("DEPRECATION") // activeModemCount is Android 11+
            val slots = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) tm.activeModemCount else tm.phoneCount
            val ready = (0 until slots).count { runCatching { tm.getSimState(it) }.getOrNull() == TelephonyManager.SIM_STATE_READY }
            add("SIM slots: $slots, SIMs ready: $ready")
        }
        add("mobile data SIM carrier: ${AndroidCarrierReader(context).read()?.let { "${it.carrier}, ${it.bars} bars" } ?: "none"}")
        context.getSystemService(WifiManager::class.java)?.let { add("Wi-Fi on: ${yes(it.isWifiEnabled)}") }
        context.getSystemService(ConnectivityManager::class.java)?.let { cm ->
            @Suppress("DEPRECATION") // allNetworks: one snapshot is all this needs
            val caps = cm.allNetworks.mapNotNull { runCatching { cm.getNetworkCapabilities(it) }.getOrNull() }
            add("VPN active: ${yes(caps.any { it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) })}")
            for (c in caps) {
                val transports = TRANSPORTS.filter { (t, _) -> c.hasTransport(t) }.joinToString("+") { it.second }.ifEmpty { "other" }
                add(
                    "network: $transports, internet ${yes(c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))}, " +
                        "validated ${yes(c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))}, " +
                        "metered ${yes(!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))}, " +
                        "down ${c.linkDownstreamBandwidthKbps} kbit/s, up ${c.linkUpstreamBandwidthKbps} kbit/s",
                )
            }
        }
        add("hotspot helper on: ${yes(HotspotHelperService.running.value)}")
        add("relay mode on: ${yes(RelayService.state.value.running)}")
    }

    private fun permissions(): List<String> = buildList {
        add(Manifest.permission.CAMERA)
        add(Manifest.permission.RECORD_AUDIO)
        add(Manifest.permission.ACCESS_FINE_LOCATION)
        add(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            add(Manifest.permission.POST_NOTIFICATIONS)
            add(Manifest.permission.NEARBY_WIFI_DEVICES)
        }
    }

    private fun yes(b: Boolean) = if (b) "yes" else "no"

    private fun time(ms: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))

    @RequiresApi(Build.VERSION_CODES.R)
    private fun reasonName(r: Int): String = when (r) {
        ApplicationExitInfo.REASON_EXIT_SELF -> "exit self"
        ApplicationExitInfo.REASON_SIGNALED -> "signaled"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "low memory"
        ApplicationExitInfo.REASON_CRASH -> "crash"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "native crash"
        ApplicationExitInfo.REASON_ANR -> "not responding (ANR)"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "initialization failure"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "permission change"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive resource usage"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "user requested"
        ApplicationExitInfo.REASON_USER_STOPPED -> "user stopped"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "dependency died"
        ApplicationExitInfo.REASON_OTHER -> "other"
        else -> "reason $r"
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun thermalName(s: Int): String = when (s) {
        PowerManager.THERMAL_STATUS_NONE -> "none"
        PowerManager.THERMAL_STATUS_LIGHT -> "light"
        PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
        PowerManager.THERMAL_STATUS_SEVERE -> "severe"
        PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
        PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
        PowerManager.THERMAL_STATUS_SHUTDOWN -> "shutdown"
        else -> "status $s"
    }

    private const val MIB = 1024L * 1024

    private val TRANSPORTS = listOf(
        NetworkCapabilities.TRANSPORT_WIFI to "wifi",
        NetworkCapabilities.TRANSPORT_CELLULAR to "cellular",
        NetworkCapabilities.TRANSPORT_ETHERNET to "ethernet",
        NetworkCapabilities.TRANSPORT_VPN to "vpn",
        NetworkCapabilities.TRANSPORT_BLUETOOTH to "bluetooth",
    )
}
