package com.streamwizard.irl.stream

import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * Feeds the [EventLog] from the stream state (SWIRL-126): [StreamEventDiff] lines on every change,
 * and the thermal status while the stream is live (API 29+). Every bitrate target change goes to
 * the app log (logcat) only; the event log gets a summary (SWIRL-342).
 */
class StreamEventObserver(context: Context, private val log: EventLog) {
    private val power = context.applicationContext.getSystemService(PowerManager::class.java)
    private var thermal: Any? = null

    @Volatile
    private var lastThermal = -1

    fun watch(state: StateFlow<StreamState>, scope: CoroutineScope) {
        val diff = StreamEventDiff(SystemClock::elapsedRealtime, trace = { Log.i(TAG, it) })
        // StateFlow is conflated: a state that lasts shorter than one collect can be skipped; counters still show it.
        scope.launch {
            state.collect { s ->
                diff.next(s).forEach(log::add)
                if (Build.VERSION.SDK_INT >= 29) updateThermal(s.isLive)
            }
        }
    }

    @RequiresApi(29)
    private fun updateThermal(live: Boolean) {
        val pm = power ?: return
        val current = thermal as PowerManager.OnThermalStatusChangedListener?
        if (live && current == null) {
            val listener = PowerManager.OnThermalStatusChangedListener(::onThermal)
            pm.addThermalStatusListener(Runnable::run, listener)
            thermal = listener
        } else if (!live && current != null) {
            pm.removeThermalStatusListener(current)
            thermal = null
            synchronized(this) { lastThermal = -1 }
        }
    }

    /** Logs only a change (the system may also report the current status on registration). */
    private fun onThermal(status: Int) {
        synchronized(this) {
            if (status == lastThermal) return
            lastThermal = status
        }
        log.add("thermal: ${thermalLabel(status)}")
    }

    private fun thermalLabel(status: Int): String = when (status) {
        PowerManager.THERMAL_STATUS_NONE -> "none"
        PowerManager.THERMAL_STATUS_LIGHT -> "light"
        PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
        PowerManager.THERMAL_STATUS_SEVERE -> "severe"
        PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
        PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
        PowerManager.THERMAL_STATUS_SHUTDOWN -> "shutdown"
        else -> "status $status"
    }

    private companion object {
        const val TAG = "SwirlEvents"
    }
}
