package com.streamwizard.irl.stream

import android.content.ComponentCallbacks2
import android.os.PowerManager
import com.streamwizard.irl.ui.screens.live.heatWord

/**
 * A battery, memory or heat warning for the live screen's banner (SWIRL-124). [urgent]: the stream
 * may stop soon (battery 5 % or less, heat CRITICAL, memory critical); it outranks a lost link.
 */
data class PowerWarning(val title: String, val body: String, val urgent: Boolean = false)

/**
 * Low battery, low memory and heat protection while live (SWIRL-124, heat policy SWIRL-350,
 * research note `heat-warning-policy`): readings in, steps out. The stream is always the last
 * thing to stop, never audio-only or a frozen frame; heat never caps the bitrate.
 *
 * | Heat | Banner | Step |
 * |---|---|---|
 * | NONE to SEVERE (status or forecast) | none (the phone chip stays plain) | none, the recording keeps running |
 * | CRITICAL (thermal, or forecast on 2 polls) | urgent "Phone is too hot" | phone recording stops, PiP off |
 * | thermal EMERGENCY or SHUTDOWN, 2 readings in a row | | the stream stops with a message |
 *
 * | Other reading | Step |
 * |---|---|
 * | memory RUNNING_LOW, `MemoryInfo.lowMemory`, `onLowMemory` | the phone recording stops |
 * | memory COMPLETE (next to be killed) | the stream stops with a message |
 * | battery 2 % or less, not charging, 2 readings in a row | the stream stops with a message |
 *
 * Memory and battery levels get a banner too, battery at 15 % and 5 % not charging; the most
 * serious banner shows ([PowerWarning]).
 *
 * The forecast counts once 2 polls in a row reach CRITICAL. No fixed battery temperature anywhere.
 * CRITICAL starts at once and ends only after the reading (forecast included) stayed below it for
 * [holdMs], so the chip and banner do not flicker. Memory pressure holds for [holdMs] after its
 * last report. A stopped recording stays stopped for the rest of the stream. Main thread only.
 */
class PowerProtection(
    private val actions: Actions,
    private val clockMs: () -> Long,
    private val holdMs: Long = HOLD_MS,
) {
    interface Actions {
        /** Stops the phone recording; true when one was running. */
        fun stopRecording(): Boolean

        /** The banner (null: none). */
        fun setWarning(warning: PowerWarning?)

        /** The phone chip's heat as a `THERMAL_STATUS_*`: CRITICAL while too hot (hold included), else NONE. */
        fun setHeat(status: Int)

        fun stopStream(message: String)

        /** One line for the event log. */
        fun log(line: String)
    }

    private var thermal = NONE

    /** Thermal readings in a row at EMERGENCY or worse. */
    private var hotReadings = 0
    private var lastForecast = NONE
    private var forecast = NONE

    /** Heat at CRITICAL, cool-down hold included. */
    private var tooHot = false
    private var coolSinceMs: Long? = null
    private var memory = 0
    private var memoryAtMs = 0L
    private var batteryPercent: Int? = null
    private var charging = false

    /** Battery readings in a row at [BATTERY_STOP] or less, not charging. */
    private var emptyReadings = 0
    private var recordingStopped = false
    private var recordingWasRunning = false
    private var streamStopped = false
    private var warning: PowerWarning? = null
    private var heat = NONE

    /** False once a step stopped the phone recording: a recording must not start again this stream. */
    val allowsRecording: Boolean get() = !recordingStopped

    /** `PowerManager.THERMAL_STATUS_*`: from the listener and from every poll. */
    fun onThermalStatus(status: Int) {
        thermal = status
        hotReadings = if (status >= PowerManager.THERMAL_STATUS_EMERGENCY) hotReadings + 1 else 0
        evaluate()
    }

    /** `PowerManager.getThermalHeadroom` and `getThermalHeadroomThresholds` (status → headroom), one poll. */
    fun onHeadroom(headroom: Float, thresholds: Map<Int, Float>) {
        val reading = headroomStatus(headroom, thresholds)
        forecast = minOf(reading, lastForecast)
        lastForecast = reading
        evaluate()
    }

    /** The battery level (null: no battery present, or unknown) and whether it is charging or full. */
    fun onBattery(percent: Int?, charging: Boolean) {
        batteryPercent = percent
        this.charging = charging
        emptyReadings = if (percent != null && !charging && percent <= BATTERY_STOP) emptyReadings + 1 else 0
        evaluate()
    }

    /** `ComponentCallbacks2.TRIM_MEMORY_*`. */
    fun onTrimMemory(level: Int) = onMemory(memoryLevel(level))

    /** `MemoryInfo.lowMemory` or `onLowMemory`. */
    fun onLowMemory() = onMemory(MEMORY_LOW)

    /** Re-checks the holds; call it every few seconds. */
    fun tick() = evaluate()

    /** A new stream: no readings, no steps taken. Calls no action. */
    fun reset() {
        thermal = NONE
        hotReadings = 0
        lastForecast = NONE
        forecast = NONE
        tooHot = false
        coolSinceMs = null
        memory = 0
        batteryPercent = null
        charging = false
        emptyReadings = 0
        recordingStopped = false
        recordingWasRunning = false
        streamStopped = false
        warning = null
        heat = NONE
    }

    private fun onMemory(level: Int) {
        if (level == 0) return
        val now = clockMs()
        memory = if (memory > 0 && now - memoryAtMs < holdMs) maxOf(memory, level) else level
        memoryAtMs = now
        evaluate()
    }

    private fun evaluate() {
        if (streamStopped) return
        val now = clockMs()
        updateTooHot(now)
        if (memory > 0 && now - memoryAtMs >= holdMs) memory = 0
        val battery = batteryPercent.takeUnless { charging }
        val stop = when {
            hotReadings >= STOP_READINGS -> "Phone too hot. Stream stopped."
            memory >= MEMORY_KILL -> "Phone out of memory. Stream stopped."
            emptyReadings >= STOP_READINGS -> "Battery empty. Stream stopped."
            else -> null
        }
        if (!recordingStopped && (tooHot || memory >= MEMORY_LOW || stop != null)) {
            recordingStopped = true
            recordingWasRunning = actions.stopRecording()
            actions.log("power: phone recording stopped${if (recordingWasRunning) "" else " (none ran)"}")
        }
        val chipHeat = if (tooHot) CRITICAL else NONE
        if (chipHeat != heat) {
            heat = chipHeat
            actions.setHeat(heat)
        }
        val next = warning(battery)
        if (next != warning) {
            actions.log("power: ${next?.title ?: "no warning"}")
            warning = next
            actions.setWarning(next)
        }
        if (stop != null) {
            streamStopped = true
            actions.log("power: $stop")
            actions.stopStream(stop)
        }
    }

    private fun updateTooHot(now: Long) {
        if (maxOf(thermal, forecast) >= CRITICAL) {
            tooHot = true
            coolSinceMs = null
        } else if (tooHot) {
            val since = coolSinceMs ?: now.also { coolSinceMs = it }
            if (now - since >= holdMs) {
                tooHot = false
                coolSinceMs = null
            }
        }
    }

    /** The most serious banner; on a tie heat first, then memory, then battery. */
    private fun warning(battery: Int?): PowerWarning? {
        val recording = if (recordingWasRunning) "Recording stopped. " else ""
        val candidates = listOfNotNull(
            // The title's word is the phone chip's ([heatWord]): both say the same (SWIRL-346).
            if (tooHot) {
                3 to PowerWarning("Phone is ${heatWord(CRITICAL)}", "${recording}${if (charging) "Unplug the charger and put" else "Put"} it in the shade. The stream stops if it gets hotter.")
            } else {
                null
            },
            when {
                memory >= MEMORY_CRITICAL -> 3 to PowerWarning("Memory very low", "${recording}Close other apps. The stream may stop.")
                memory == MEMORY_LOW -> 2 to PowerWarning("Memory low", "${recording}Close other apps.")
                memory == MEMORY_SOME -> 1 to PowerWarning("Memory low", "Close other apps.")
                else -> null
            },
            when {
                battery == null -> null
                battery <= BATTERY_VERY_LOW -> 3 to PowerWarning("Battery very low", "$battery % left. The stream stops at $BATTERY_STOP %.")
                battery <= BATTERY_LOW -> 1 to PowerWarning("Battery low", "$battery % left. Plug in a charger.")
                else -> null
            },
        )
        return candidates.maxByOrNull { it.first }?.let { (rank, w) -> if (rank >= 3) w.copy(urgent = true) else w }
    }

    companion object {
        /** A lower heat reading or no memory report for this long before a step is undone. */
        const val HOLD_MS = 60_000L
        const val BATTERY_LOW = 15
        const val BATTERY_VERY_LOW = 5
        const val BATTERY_STOP = 2

        /** Readings in a row before heat or an empty battery stops the stream (one may be a glitch). */
        const val STOP_READINGS = 2

        private const val NONE = PowerManager.THERMAL_STATUS_NONE
        private const val CRITICAL = PowerManager.THERMAL_STATUS_CRITICAL
        private const val MEMORY_SOME = 1
        private const val MEMORY_LOW = 2
        private const val MEMORY_CRITICAL = 3
        private const val MEMORY_KILL = 4

        /** The worst status whose threshold the forecast [headroom] reaches, at most CRITICAL; NaN: none. */
        fun headroomStatus(headroom: Float, thresholds: Map<Int, Float>): Int =
            (thresholds.filter { (status, t) -> status > NONE && headroom >= t }.keys.maxOrNull() ?: NONE)
                .coerceAtMost(PowerManager.THERMAL_STATUS_CRITICAL)

        /**
         * Memory pressure from `onTrimMemory`: 0 none, 1 some, 2 low, 3 critical, 4 about to be
         * killed. UI_HIDDEN (the screen went off, another app in front) and BACKGROUND (the
         * process joined the background list) are no pressure; MODERATE (the middle of it) is some.
         */
        @Suppress("DEPRECATION") // RUNNING_* and COMPLETE: no longer sent on API 34+, but `am send-trim-memory` and older phones still do.
        fun memoryLevel(trim: Int): Int = when {
            trim >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> MEMORY_KILL
            trim >= ComponentCallbacks2.TRIM_MEMORY_MODERATE -> MEMORY_SOME
            trim >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> 0
            trim >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> MEMORY_CRITICAL
            trim >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> MEMORY_LOW
            trim >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE -> MEMORY_SOME
            else -> 0
        }
    }
}
