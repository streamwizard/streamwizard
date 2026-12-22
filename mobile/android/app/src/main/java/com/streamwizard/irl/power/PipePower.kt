package com.streamwizard.irl.power

import android.content.Context
import android.content.SharedPreferences
import android.net.wifi.WifiManager
import androidx.core.content.edit
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.encoder.BitrateMode
import com.streamwizard.irl.media.encoder.EncoderSettings

/** Switch 1 (SWIRL-476): the encoder's bitrate mode; DEFAULT = CBR where the encoder lists it, else VBR (today). */
enum class PipeBitrateMode(val key: String, val label: String) {
    DEFAULT("default", "Default"),
    CBR("cbr", "CBR"),
    VBR("vbr", "VBR"),
    ;

    companion object {
        fun fromKey(key: String?) = entries.firstOrNull { it.key == key } ?: DEFAULT
    }
}

/** Switch 6: the Wi-Fi lock the streaming service holds; LOW_LATENCY is today's (high perf before API 29). */
enum class PipeWifiLock(val key: String, val label: String) {
    LOW_LATENCY("low_latency", "Low latency"),
    HIGH_PERF("high_perf", "High perf"),
    NONE("none", "None"),
    ;

    companion object {
        fun fromKey(key: String?) = entries.firstOrNull { it.key == key } ?: LOW_LATENCY
    }
}

/**
 * Debug-only pipeline power test switches (SWIRL-476). The defaults are the app's normal set-up;
 * each applies at the next stream start (encoder switches at the next encoder start).
 */
data class PipePower(
    val bitrateMode: PipeBitrateMode = PipeBitrateMode.DEFAULT,
    val realtimePriority: Boolean = true,
    val lowLatency: Boolean = true,
    /** Switch 4: `KEY_OPERATING_RATE` = the stream fps. */
    val operatingRate: Boolean = false,
    /** Switch 5: 0 = today's ([com.streamwizard.irl.media.encoder.EncoderRequest.DEFAULT_KEYFRAME_INTERVAL_SEC]). */
    val keyframeIntervalS: Int = 0,
    val wifiLock: PipeWifiLock = PipeWifiLock.LOW_LATENCY,
    val sustainedPerformance: Boolean = false,
    /** Switch 8: the overlay painter skips frames when no page invalidated, On by default since SWIRL-499. */
    val overlayRepaintOnChange: Boolean = true,
    // Switch 9, sender pass-through (wired into NativeSender later): 0 / true / -1 = the sender's defaults.
    val probeIntervalMs: Int = 0,
    val audioCopies: Boolean = true,
    val wakeQuantumUs: Int = -1,
    /** SWIRL-477: the sender keeps an idle link silent while another is healthy (passed to the native sender). */
    val standbySilent: Boolean = false,
    /** SWIRL-477: cellular is requested only when Wi-Fi is missing or bad, released after Wi-Fi is healthy again ([com.streamwizard.irl.net.CellularOnDemand]). */
    val cellularOnDemand: Boolean = false,
) {
    /** All switches as `key=value`, for the `cfg` line. */
    fun line(): String = with(PipePowerSwitches) {
        "$KEY_BITRATE_MODE=${bitrateMode.key} $KEY_REALTIME_PRIORITY=$realtimePriority $KEY_LOW_LATENCY=$lowLatency " +
            "$KEY_OPERATING_RATE=$operatingRate $KEY_KEYFRAME_INTERVAL=$keyframeIntervalS $KEY_WIFI_LOCK=${wifiLock.key} " +
            "$KEY_SUSTAINED=$sustainedPerformance $KEY_OVERLAY_ON_CHANGE=$overlayRepaintOnChange " +
            "$KEY_PROBE_INTERVAL=$probeIntervalMs $KEY_AUDIO_COPIES=$audioCopies $KEY_WAKE_QUANTUM=$wakeQuantumUs " +
            "$KEY_STANDBY_SILENT=$standbySilent $KEY_CELLULAR_ON_DEMAND=$cellularOnDemand"
    }
}

/** The encoder switches over [EncoderSettings] from `settingsFor`; [PipePower] defaults return them unchanged. */
fun EncoderSettings.withPipePower(p: PipePower): EncoderSettings = copy(
    bitrateMode = when (p.bitrateMode) {
        PipeBitrateMode.DEFAULT -> bitrateMode
        PipeBitrateMode.CBR -> BitrateMode.CBR
        PipeBitrateMode.VBR -> BitrateMode.VBR
    },
    realtimePriority = realtimePriority && p.realtimePriority,
    lowLatency = lowLatency && p.lowLatency,
    operatingRate = p.operatingRate,
    keyframeIntervalSec = if (p.keyframeIntervalS > 0) p.keyframeIntervalS else keyframeIntervalSec,
)

/** The `WifiManager` lock mode for [lock], or null for none. */
@Suppress("DEPRECATION") // HIGH_PERF: what API < 29 has; on API 34+ the platform ignores it
fun wifiLockMode(lock: PipeWifiLock, sdkInt: Int): Int? = when (lock) {
    PipeWifiLock.NONE -> null
    PipeWifiLock.HIGH_PERF -> WifiManager.WIFI_MODE_FULL_HIGH_PERF
    PipeWifiLock.LOW_LATENCY -> if (sdkInt >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
}

/** Name of a [wifiLockMode] value on [sdkInt], for the `cfg` line; API 34+ ignores a high-perf lock. */
@Suppress("DEPRECATION")
fun wifiLockName(mode: Int?, sdkInt: Int): String = when (mode) {
    null -> "none"
    WifiManager.WIFI_MODE_FULL_LOW_LATENCY -> "low_latency"
    WifiManager.WIFI_MODE_FULL_HIGH_PERF -> if (sdkInt >= 34) "high_perf_noop" else "high_perf"
    else -> "mode$mode"
}

/**
 * Where the switches live: shared preferences, set in Settings > Developer or by the debug build's
 * `PipePowerReceiver` (adb). Release builds always get the defaults.
 */
object PipePowerSwitches {
    const val FILE = "dev_pipe_power"
    const val KEY_BITRATE_MODE = "bitrate_mode"
    const val KEY_REALTIME_PRIORITY = "realtime_priority"
    const val KEY_LOW_LATENCY = "low_latency"
    const val KEY_OPERATING_RATE = "operating_rate"
    const val KEY_KEYFRAME_INTERVAL = "keyframe_interval_s"
    const val KEY_WIFI_LOCK = "wifi_lock"
    const val KEY_SUSTAINED = "sustained_performance"
    const val KEY_OVERLAY_ON_CHANGE = "overlay_repaint_on_change"
    const val KEY_PROBE_INTERVAL = "probe_interval_ms"
    const val KEY_AUDIO_COPIES = "audio_copies"
    const val KEY_WAKE_QUANTUM = "wake_quantum_us"
    const val KEY_STANDBY_SILENT = "standby_silent"
    const val KEY_CELLULAR_ON_DEMAND = "cellular_on_demand"

    private val BOOLEAN_KEYS = setOf(
        KEY_REALTIME_PRIORITY, KEY_LOW_LATENCY, KEY_OPERATING_RATE, KEY_SUSTAINED, KEY_OVERLAY_ON_CHANGE, KEY_AUDIO_COPIES,
        KEY_STANDBY_SILENT, KEY_CELLULAR_ON_DEMAND,
    )
    private val INT_RANGES = mapOf(
        KEY_KEYFRAME_INTERVAL to 0..3600,
        KEY_PROBE_INTERVAL to 0..60_000,
        KEY_WAKE_QUANTUM to -1..1_000_000,
    )

    fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /**
     * An adb extra ([key], [value] as sent) in the type it is stored as: enum key String, Int in its
     * range, Boolean; numbers and booleans also from strings. Null: unknown key or bad value (not stored).
     */
    fun coerce(key: String, value: Any?): Any? = when (key) {
        KEY_BITRATE_MODE -> value?.toString()?.takeIf { v -> PipeBitrateMode.entries.any { it.key == v } }
        KEY_WIFI_LOCK -> value?.toString()?.takeIf { v -> PipeWifiLock.entries.any { it.key == v } }
        in INT_RANGES -> when (value) {
            is Int -> value
            is Long -> value.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt()
            is String -> value.trim().toIntOrNull()
            else -> null
        }?.takeIf { it in INT_RANGES.getValue(key) }
        in BOOLEAN_KEYS -> when (value) {
            is Boolean -> value
            is String -> value.trim().lowercase().toBooleanStrictOrNull()
            else -> null
        }
        else -> null
    }

    /** The last [read] result: for code without a Context (the sender's switches in ProtocolUplink). */
    @Volatile var lastRead: PipePower = PipePower()
        private set

    fun read(context: Context): PipePower =
        (if (BuildConfig.DEBUG) fromMap(prefs(context).all) else PipePower()).also { lastRead = it }

    /** Each key on its own: a value of the wrong type (an old file, a hand edit) is the default, never a crash. */
    fun fromMap(all: Map<String, *>): PipePower {
        val d = PipePower()
        fun flag(key: String, default: Boolean) = coerce(key, all[key]) as? Boolean ?: default
        fun int(key: String, default: Int) = coerce(key, all[key]) as? Int ?: default
        return PipePower(
            bitrateMode = PipeBitrateMode.fromKey(coerce(KEY_BITRATE_MODE, all[KEY_BITRATE_MODE]) as? String),
            realtimePriority = flag(KEY_REALTIME_PRIORITY, d.realtimePriority),
            lowLatency = flag(KEY_LOW_LATENCY, d.lowLatency),
            operatingRate = flag(KEY_OPERATING_RATE, d.operatingRate),
            keyframeIntervalS = int(KEY_KEYFRAME_INTERVAL, d.keyframeIntervalS),
            wifiLock = PipeWifiLock.fromKey(coerce(KEY_WIFI_LOCK, all[KEY_WIFI_LOCK]) as? String),
            sustainedPerformance = flag(KEY_SUSTAINED, d.sustainedPerformance),
            overlayRepaintOnChange = flag(KEY_OVERLAY_ON_CHANGE, d.overlayRepaintOnChange),
            probeIntervalMs = int(KEY_PROBE_INTERVAL, d.probeIntervalMs),
            audioCopies = flag(KEY_AUDIO_COPIES, d.audioCopies),
            wakeQuantumUs = int(KEY_WAKE_QUANTUM, d.wakeQuantumUs),
            standbySilent = flag(KEY_STANDBY_SILENT, d.standbySilent),
            cellularOnDemand = flag(KEY_CELLULAR_ON_DEMAND, d.cellularOnDemand),
        )
    }

    fun save(context: Context, p: PipePower) = prefs(context).edit {
        lastRead = if (BuildConfig.DEBUG) p else PipePower()
        putString(KEY_BITRATE_MODE, p.bitrateMode.key)
        putBoolean(KEY_REALTIME_PRIORITY, p.realtimePriority)
        putBoolean(KEY_LOW_LATENCY, p.lowLatency)
        putBoolean(KEY_OPERATING_RATE, p.operatingRate)
        putInt(KEY_KEYFRAME_INTERVAL, p.keyframeIntervalS)
        putString(KEY_WIFI_LOCK, p.wifiLock.key)
        putBoolean(KEY_SUSTAINED, p.sustainedPerformance)
        putBoolean(KEY_OVERLAY_ON_CHANGE, p.overlayRepaintOnChange)
        putInt(KEY_PROBE_INTERVAL, p.probeIntervalMs)
        putBoolean(KEY_AUDIO_COPIES, p.audioCopies)
        putInt(KEY_WAKE_QUANTUM, p.wakeQuantumUs)
        putBoolean(KEY_STANDBY_SILENT, p.standbySilent)
        putBoolean(KEY_CELLULAR_ON_DEMAND, p.cellularOnDemand)
    }
}
