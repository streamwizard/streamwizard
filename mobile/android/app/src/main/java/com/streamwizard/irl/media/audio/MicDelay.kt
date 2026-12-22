package com.streamwizard.irl.media.audio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * An input device as far as the mic delay setting needs it (SWIRL-197): the device type
 * (`AudioDeviceInfo.getType()`) and its product name. Never a serial number or an address, and
 * for Bluetooth not even the name (the user gave it, SWIRL-115): [of] leaves it empty.
 */
data class MicDevice(val type: Int, val productName: String) {
    /** A USB, wired or Bluetooth microphone: it can have a [MicDelaySettings] entry. The phone's own mic cannot. */
    val external: Boolean get() = isExternalMicType(type)

    /** The settings key, "USB headset / Arctis Nova Pro Wireless" or "Bluetooth SCO"; null for a mic without a setting. */
    val key: String? get() = if (external) micDelayKey(type, productName) else null

    /** For the stream test screen and logs: "USB headset / Arctis Nova Pro Wireless", "phone". */
    val label: String get() = when {
        external -> micDelayKey(type, productName)
        type == BUILTIN_MIC -> "phone"
        else -> audioDeviceTypeName(type)
    }

    companion object {
        @SuppressLint("InlinedApi")
        const val BUILTIN_MIC = AudioDeviceInfo.TYPE_BUILTIN_MIC

        fun of(device: AudioDeviceInfo): MicDevice =
            MicDevice(device.type, if (isBluetoothMicType(device.type)) "" else device.productName?.toString().orEmpty())
    }
}

/**
 * Input types that get a mic delay setting: USB, wired and Bluetooth microphones (SWIRL-115).
 * The built-in mic and the rest always run without one.
 */
@SuppressLint("InlinedApi") // only compared, never passed to the platform
fun isExternalMicType(type: Int): Boolean = when (type) {
    AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY, AudioDeviceInfo.TYPE_WIRED_HEADSET -> true
    else -> isBluetoothMicType(type)
}

/** Bluetooth inputs (SCO, LE audio): their product name is a name the user gave, never used. */
@SuppressLint("InlinedApi")
fun isBluetoothMicType(type: Int): Boolean = type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET

/**
 * The settings key of a mic: device type and product name ("USB headset / Arctis Nova Pro
 * Wireless"); for Bluetooth the type only ("Bluetooth SCO", "BLE headset").
 */
fun micDelayKey(type: Int, productName: String): String {
    if (isBluetoothMicType(type)) return audioDeviceTypeName(type)
    val name = productName.trim().ifEmpty { "unnamed" }
    return "${audioDeviceTypeName(type)} / $name"
}

/**
 * The input Android routes a recording to by default when [devices] (`GET_DEVICES_INPUTS`) are
 * attached: an external USB or wired mic before the phone's own, else the built-in mic, else null.
 * Only a guess for the stream test screen while nothing records; a running stream shows its real
 * route ([ActiveMic]).
 * shortcut: ignores the mic choice (SWIRL-115), so before a stream it shows the phone mic when
 * Bluetooth is chosen; use chooseInput with the saved choice if that confuses streamers.
 */
@SuppressLint("InlinedApi")
fun guessInputRoute(devices: List<MicDevice>): MicDevice? {
    for (type in EXTERNAL_PRIORITY) devices.firstOrNull { it.type == type }?.let { return it }
    return devices.firstOrNull { it.type == MicDevice.BUILTIN_MIC }
}

@SuppressLint("InlinedApi")
private val EXTERNAL_PRIORITY = intArrayOf(
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY,
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
)

/** The mic delay of [device] in ms (0 for the built-in mic and unknown devices). */
fun MicDelaySettings.delayMsFor(device: MicDevice?): Int = device?.key?.let { delayMs(it) } ?: 0

/** The mic delay field's text as ms in [MicDelaySettings.MIN_MS]..[MicDelaySettings.MAX_MS], or null. */
fun parseMicDelayMs(text: String): Int? = text.trim().toIntOrNull()?.takeIf { it in MicDelaySettings.MIN_MS..MicDelaySettings.MAX_MS }

/** The `SwirlAudio` line for the delay in use on [device] (type and product name only). */
fun micDelayLogLine(device: MicDevice?, delayMs: Int): String = when {
    device == null -> "mic delay: 0 ms (no routed input)"
    !device.external -> "mic delay: 0 ms (${device.label}, no delay setting)"
    else -> "mic delay: $delayMs ms for ${device.label}"
}

/**
 * Per-device mic delay (SWIRL-197): how much later than `AudioRecord.getTimestamp` reports an
 * external microphone delivers its sound (e.g. a wireless headset's base station on USB-C,
 * ~50-70 ms). The audio `capture_ts` is lowered by it while that device is the route.
 * Keys come from [micDelayKey]; values are clamped to [MIN_MS]..[MAX_MS]; default 0.
 */
interface MicDelaySettings {
    fun delayMs(key: String): Int

    fun setDelayMs(key: String, ms: Int)

    /** Every saved delay by device key (settings export, SWIRL-127). */
    fun all(): Map<String, Int>

    companion object {
        const val MIN_MS = 0
        const val MAX_MS = 500

        fun clamp(ms: Int) = ms.coerceIn(MIN_MS, MAX_MS)
    }
}

/** In memory (tests, and a fallback). */
class InMemoryMicDelaySettings : MicDelaySettings {
    private val map = HashMap<String, Int>()

    @Synchronized override fun delayMs(key: String) = map[key] ?: 0

    @Synchronized override fun setDelayMs(key: String, ms: Int) {
        val v = MicDelaySettings.clamp(ms)
        if (v == 0) map.remove(key) else map[key] = v
    }

    @Synchronized override fun all(): Map<String, Int> = map.toMap()
}

/**
 * App-private SharedPreferences file `swirl_mic_delay` (MODE_PRIVATE): one int per device key.
 * Nothing secret: a device type, a product name and a number. Writes are asynchronous.
 */
class SharedPreferencesMicDelaySettings(context: Context) : MicDelaySettings {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun delayMs(key: String) = MicDelaySettings.clamp(prefs.getInt(PREFIX + key, 0))

    override fun setDelayMs(key: String, ms: Int) {
        val v = MicDelaySettings.clamp(ms)
        prefs.edit { if (v == 0) remove(PREFIX + key) else putInt(PREFIX + key, v) }
    }

    override fun all(): Map<String, Int> = prefs.all.mapNotNull { (k, v) ->
        if (k.startsWith(PREFIX) && v is Int) k.removePrefix(PREFIX) to MicDelaySettings.clamp(v) else null
    }.toMap()

    companion object {
        /** Reset settings (SWIRL-126) clears this file. */
        const val FILE = "swirl_mic_delay"
        private const val PREFIX = "delay_ms:"
    }
}

/**
 * Picks the mic delay of the routed input while capture runs (SWIRL-197): [onRoute] at start and
 * at every route change ([AudioRouteWatcher], any thread) requests the delay of the new device
 * (0 for the built-in mic and every device without a setting), so a delay only applies while its
 * device is the route; [recheck] (the encoder thread, a few times a second) requests it again when
 * the current device's setting was changed meanwhile. [request] gets µs
 * ([AudioCapturePump.setMicDelayUs]). One [log] line per route change and per changed value
 * (device type and product name only).
 */
class MicDelayControl(
    private val settings: MicDelaySettings,
    private val request: (Long) -> Unit,
    private val publishDevice: (MicDevice?) -> Unit = {},
    private val log: (String) -> Unit = {},
) {
    private var device: MicDevice? = null
    private var delayMs = 0
    private var closed = false

    /** The delay requested now, ms. */
    val currentMs: Int @Synchronized get() = delayMs

    @Synchronized
    fun onRoute(newDevice: MicDevice?) {
        if (closed) return
        device = newDevice
        delayMs = settings.delayMsFor(newDevice)
        request(delayMs * 1_000L)
        publishDevice(newDevice)
        log(micDelayLogLine(newDevice, delayMs))
    }

    @Synchronized
    fun recheck() {
        if (closed) return
        val d = device?.takeIf { it.external } ?: return
        val ms = settings.delayMsFor(d)
        if (ms == delayMs) return
        delayMs = ms
        request(ms * 1_000L)
        log(micDelayLogLine(d, ms) + " (setting changed)")
    }

    /** Capture ended: later calls (a route callback still queued) do nothing; publishes no device. */
    @Synchronized
    fun close() {
        closed = true
        publishDevice(null)
    }
}

/**
 * The input device of the running microphone capture (process-wide, for the stream test screen):
 * set by [MicrophoneAacEncoder] at start and at every route change, null while nothing records.
 */
object ActiveMic {
    private val routed = MutableStateFlow<MicDevice?>(null)

    val device: StateFlow<MicDevice?> = routed.asStateFlow()

    fun set(device: MicDevice?) {
        routed.value = device
    }
}
