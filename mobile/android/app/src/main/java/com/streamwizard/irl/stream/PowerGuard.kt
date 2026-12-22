package com.streamwizard.irl.stream

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Feeds [PowerProtection] while the stream is live (SWIRL-124) and applies its steps: the
 * [stopRecording] hook, the banner and chip heat on [controller] ([setPowerLimits]), and
 * [StreamController.stop] with the reason. Readings: the thermal status listener (API 29+), the
 * battery broadcast (each one a battery reading), `onTrimMemory`, and every [POLL_MS] the thermal
 * status again (a second reading comes at most one poll later), the thermal headroom forecast
 * (API 35+, mapped on `getThermalHeadroomThresholds`) and `MemoryInfo.lowMemory`. All on the main
 * thread (the controller's scope). Each poll logs one "heat:" line (status, forecast, battery °C).
 */
class PowerGuard(
    context: Context,
    private val controller: StreamController,
    private val stopRecording: () -> Boolean,
    private val eventLog: (String) -> Unit,
    /** Too hot (CRITICAL) or not, for picture-in-picture (SWIRL-347, SWIRL-350); its note goes into the heat banner. */
    private val pipHeat: (tooHot: Boolean) -> String? = { null },
) {
    private val app = context.applicationContext
    private val power = app.getSystemService(PowerManager::class.java)
    private val activities = app.getSystemService(ActivityManager::class.java)
    private val actions = Actions()
    private val protection = PowerProtection(actions, SystemClock::elapsedRealtime)
    private var thermalListener: Any? = null
    private var pollJob: Job? = null

    /** The last battery temperature, °C, for the poll's log line. */
    private var batteryCelsius: Double? = null

    /** PiP's note for the heat banner; [Actions.setHeat] comes before [Actions.setWarning] in one evaluation. */
    private var pipNote: String? = null

    /** Read on the control thread when a pipeline starts: false once a step stopped the recording. */
    @Volatile
    var allowsRecording = true
        private set

    private val battery = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = onBatteryIntent(intent)
    }

    private val memory = object : ComponentCallbacks2 {
        override fun onTrimMemory(level: Int) = protection.onTrimMemory(level)

        override fun onConfigurationChanged(newConfig: Configuration) = Unit

        @Deprecated("Deprecated in Java")
        override fun onLowMemory() = protection.onLowMemory()
    }

    fun watch() {
        controller.scope.launch {
            controller.state.map { it.isLive }.distinctUntilChanged().collect { live -> if (live) start() else stop() }
        }
    }

    private fun start() {
        protection.reset()
        allowsRecording = true
        // A sticky broadcast: the current level arrives at once.
        ContextCompat.registerReceiver(app, battery, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        app.registerComponentCallbacks(memory)
        if (Build.VERSION.SDK_INT >= 29) addThermalListener()
        pollJob = controller.scope.launch {
            while (isActive) {
                poll()
                delay(POLL_MS)
            }
        }
    }

    private fun stop() {
        pollJob?.cancel()
        pollJob = null
        runCatching { app.unregisterReceiver(battery) }
        app.unregisterComponentCallbacks(memory)
        if (Build.VERSION.SDK_INT >= 29) removeThermalListener()
        protection.reset()
        allowsRecording = true
        batteryCelsius = null
        // The next stream starts cool for PiP too (SWIRL-347).
        pipNote = pipHeat(false)
        controller.setPowerLimits(null, null)
        controller.setPowerHeat(PowerManager.THERMAL_STATUS_NONE)
    }

    private fun poll() {
        // A system service that throws must not take the stream (and the app) down with it.
        val pm = power
        val status = if (Build.VERSION.SDK_INT >= 29 && pm != null) runCatching { pm.currentThermalStatus }.getOrNull() else null
        status?.let(protection::onThermalStatus)
        val low = runCatching { ActivityManager.MemoryInfo().also { activities?.getMemoryInfo(it) }.lowMemory }.getOrDefault(false)
        if (low) protection.onLowMemory()
        // The one headroom call per poll: called more often it returns NaN.
        val forecast = if (Build.VERSION.SDK_INT >= 35 && pm != null) {
            runCatching { pm.getThermalHeadroom(FORECAST_S) to pm.thermalHeadroomThresholds }.getOrNull()
        } else {
            null
        }
        forecast?.let { (headroom, thresholds) -> protection.onHeadroom(headroom, thresholds) }
        actions.log(heatLine(status, forecast?.first, batteryCelsius))
        protection.tick()
    }

    /**
     * Charging means the battery gains (status CHARGING or FULL), not just a cable: a weak power
     * bank that loses ground still warns and stops. No battery present: no battery steps.
     */
    private fun onBatteryIntent(intent: Intent?) {
        intent ?: return
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val present = intent.getBooleanExtra(BatteryManager.EXTRA_PRESENT, false)
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN)
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        val tenths = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
        batteryCelsius = tenths.takeIf { present && it != Int.MIN_VALUE }?.let { it / 10.0 }
        protection.onBattery(if (present && level >= 0 && scale > 0) level * 100 / scale else null, charging)
    }

    @RequiresApi(29)
    private fun addThermalListener() {
        val pm = power ?: return
        // On the main thread; reports the current status at once.
        val listener = PowerManager.OnThermalStatusChangedListener(protection::onThermalStatus)
        pm.addThermalStatusListener(listener)
        thermalListener = listener
    }

    @RequiresApi(29)
    private fun removeThermalListener() {
        val listener = thermalListener as PowerManager.OnThermalStatusChangedListener? ?: return
        power?.removeThermalStatusListener(listener)
        thermalListener = null
    }

    private inner class Actions : PowerProtection.Actions {
        override fun stopRecording(): Boolean {
            allowsRecording = false
            return this@PowerGuard.stopRecording()
        }

        override fun setWarning(warning: PowerWarning?) {
            val note = pipNote
            controller.setPowerLimits(null, if (note != null && warning != null) warning.copy(body = "${warning.body} $note") else warning)
        }

        override fun setHeat(status: Int) {
            pipNote = pipHeat(status >= PowerManager.THERMAL_STATUS_CRITICAL)
            controller.setPowerHeat(status)
        }

        override fun stopStream(message: String) = controller.stop(message)

        override fun log(line: String) {
            Log.i(TAG, line)
            eventLog(line)
        }
    }

    internal companion object {
        private const val TAG = "SwirlPower"
        private const val POLL_MS = 10_000L
        private const val FORECAST_S = 10

        /** "heat: status 2, forecast 0.84 (10 s), battery 41.5 °C"; "n/a" for a value not read (NaN too). */
        fun heatLine(status: Int?, headroom: Float?, batteryCelsius: Double?): String {
            val forecast = headroom?.takeUnless { it.isNaN() }?.toString() ?: "n/a"
            val battery = batteryCelsius?.let { "$it °C" } ?: "n/a"
            return "heat: status ${status ?: "n/a"}, forecast $forecast ($FORECAST_S s), battery $battery"
        }
    }
}
