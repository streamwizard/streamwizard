package com.streamwizard.irl.media.audio

import android.annotation.SuppressLint
import android.media.AudioDeviceInfo
import android.media.AudioRecord
import android.media.AudioRouting
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log

/**
 * A short name for an input device type (`AudioDeviceInfo.getType()`), for logs: the type only,
 * never a device name or address.
 */
@SuppressLint("InlinedApi") // only compared, never passed to the platform
fun audioDeviceTypeName(type: Int): String = when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_MIC -> "built-in mic"
    AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired headset"
    AudioDeviceInfo.TYPE_USB_HEADSET -> "USB headset"
    AudioDeviceInfo.TYPE_USB_DEVICE -> "USB device"
    AudioDeviceInfo.TYPE_USB_ACCESSORY -> "USB accessory"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "Bluetooth SCO"
    AudioDeviceInfo.TYPE_BLE_HEADSET -> "BLE headset"
    AudioDeviceInfo.TYPE_TELEPHONY -> "telephony"
    AudioDeviceInfo.TYPE_REMOTE_SUBMIX -> "remote submix"
    AudioDeviceInfo.TYPE_UNKNOWN -> "unknown"
    else -> "type $type"
}

/**
 * The decisions of [AudioRouteWatcher] on device ids only ([NONE]: no device), so they are unit
 * testable without `AudioDeviceInfo`. Thread-safe: [start] runs on the capture thread, the rest on
 * the main looper.
 *
 * Android sends no routing event for the first route, and `routedDevice` can still be null right
 * after `startRecording`. With none at start the watcher re-checks ([poll]) until a device shows up
 * or [giveUpMs] passes. The first device found in that time, from a poll or the listener, is
 * [Verdict.LATE] (logged as late); later new ids are [Verdict.CHANGED].
 * After [Verdict.GIVE_UP] the route stays [NONE] (taken as the built-in mic by the watcher), so a
 * device after that is a real change: [Verdict.CHANGED].
 */
class AudioRouteTracker(private val giveUpMs: Long = 3_000) {
    enum class Verdict { AT_START, NONE_AT_START, LATE, CHANGED, DUPLICATE, POLL_AGAIN, GIVE_UP, STOP }

    private var lastId = NONE
    private var waitingLate = true // no device known yet: before start, or none at start
    private var stopped = false

    /** The routed device at start; [Verdict.NONE_AT_START] means: start polling. */
    @Synchronized fun start(id: Int): Verdict {
        if (!waitingLate && id == lastId) return Verdict.DUPLICATE // the listener was first
        lastId = id
        waitingLate = id == NONE
        return if (waitingLate) Verdict.NONE_AT_START else Verdict.AT_START
    }

    /** A routing callback: [Verdict.LATE], [Verdict.CHANGED] or [Verdict.DUPLICATE]. */
    @Synchronized fun onRoute(id: Int): Verdict {
        if (stopped || id == lastId) return Verdict.DUPLICATE
        lastId = id
        if (!waitingLate) return Verdict.CHANGED
        waitingLate = false
        return Verdict.LATE
    }

    /** A re-check [elapsedMs] after start: [Verdict.LATE], [Verdict.POLL_AGAIN], [Verdict.GIVE_UP] or [Verdict.STOP]. */
    @Synchronized fun poll(id: Int, elapsedMs: Long): Verdict = when {
        stopped || !waitingLate -> Verdict.STOP // stopped, or the listener found it first
        id != NONE -> onRoute(id)
        elapsedMs >= giveUpMs -> Verdict.GIVE_UP.also { waitingLate = false }
        else -> Verdict.POLL_AGAIN
    }

    @Synchronized fun stop() {
        stopped = true
    }

    companion object {
        const val NONE = -1
    }
}

/**
 * Watches the `AudioRecord`'s input route (`AudioRouting.OnRoutingChangedListener`, API 24; the
 * app's minSdk is 26) and reports a change of the routed device to [onChange] (architecture §3.4:
 * the timestamper then re-learns its anchor offset without a step). Callbacks run on the main
 * looper and only read the routed device, log its type and call [onDevice] / [onChange], which
 * must be thread-safe ([AudioCapturePump.onRouteChanged]).
 *
 * [onDevice] gets the routed device (type and product name only, [MicDevice]) at [start] (on the
 * caller's thread) and on every later route (main looper): the mic delay of the route is applied
 * from it (SWIRL-197).
 *
 * The listener is added before the first read. Android sends no event for the first route, and
 * `routedDevice` can be null right after `startRecording`: then it is re-checked every [POLL_MS]
 * on the main looper for up to 3 s. The first device found (poll or listener) is logged as
 * "(late)" and goes to [onDevice] and [onChange]. Still none after 3 s, or a later
 * change to none, is taken as the built-in mic ([BUILT_IN_MIC]): the S24 records from Samsung's
 * "Built-In 2 Mic", which has no public `AudioDeviceInfo` type, so `routedDevice` stays null for
 * the whole stream. Decisions: [AudioRouteTracker].
 *
 * Call [start] after `startRecording` and [stop] before `release`, from the same thread.
 */
class AudioRouteWatcher(
    private val record: AudioRecord,
    private val tag: String,
    private val onDevice: (MicDevice?) -> Unit = {},
    private val onChange: () -> Unit,
) {
    private val handler = Handler(Looper.getMainLooper())
    private val tracker = AudioRouteTracker()
    private val listener = AudioRouting.OnRoutingChangedListener { router -> onRouting(router.routedDevice) }
    @Volatile private var startedAt = 0L

    private val poll = object : Runnable {
        override fun run() {
            val device = record.routedDevice
            when (tracker.poll(device.idOrNone(), SystemClock.elapsedRealtime() - startedAt)) {
                AudioRouteTracker.Verdict.LATE -> late(device)
                AudioRouteTracker.Verdict.POLL_AGAIN -> handler.postDelayed(this, POLL_MS)
                AudioRouteTracker.Verdict.GIVE_UP -> {
                    Log.i(tag, "audio route: still none after 3 s, taken as the built-in mic (a vendor input without a public type)")
                    onDevice(BUILT_IN_MIC)
                }
                else -> Unit
            }
        }
    }

    fun start() {
        record.addOnRoutingChangedListener(listener, handler)
        // The caller drops a watcher whose start() throws: unregister here so the listener does not leak.
        try {
            report()
        } catch (e: Exception) {
            stop()
            throw e
        }
    }

    private fun report() {
        startedAt = SystemClock.elapsedRealtime()
        val device = record.routedDevice
        when (tracker.start(device.idOrNone())) {
            AudioRouteTracker.Verdict.AT_START -> {
                Log.i(tag, "audio route: ${typeName(device)} (at start)")
                onDevice(device?.let(MicDevice::of))
            }
            AudioRouteTracker.Verdict.NONE_AT_START -> {
                Log.i(tag, "audio route: none (at start)")
                onDevice(null)
                handler.postDelayed(poll, POLL_MS)
            }
            else -> Unit
        }
    }

    fun stop() {
        tracker.stop()
        handler.removeCallbacks(poll)
        record.removeOnRoutingChangedListener(listener)
    }

    private fun late(device: AudioDeviceInfo?) {
        Log.i(tag, "audio route: ${typeName(device)} (late)")
        onDevice(device?.let(MicDevice::of))
        // The first reads may have come from another input (Bluetooth before SCO is up): re-learn, it costs no step.
        onChange()
    }

    private fun onRouting(device: AudioDeviceInfo?) {
        when (tracker.onRoute(device.idOrNone())) {
            AudioRouteTracker.Verdict.LATE -> late(device)
            AudioRouteTracker.Verdict.CHANGED -> {
                Log.i(tag, "audio route changed: ${device?.let { audioDeviceTypeName(it.type) } ?: "none (taken as the built-in mic)"}, timestamps re-learn the anchor offset")
                onDevice(device?.let(MicDevice::of) ?: BUILT_IN_MIC)
                onChange()
            }
            else -> Unit
        }
    }

    private fun typeName(device: AudioDeviceInfo?) = device?.let { audioDeviceTypeName(it.type) } ?: "none"

    private fun AudioDeviceInfo?.idOrNone() = this?.id ?: AudioRouteTracker.NONE

    private companion object {
        const val POLL_MS = 100L

        // A recording without a routed device (S24: Samsung's "Built-In 2 Mic", no public type) is the phone's mic.
        val BUILT_IN_MIC = MicDevice(AudioDeviceInfo.TYPE_BUILTIN_MIC, "")
    }
}
