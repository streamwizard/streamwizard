package com.streamwizard.irl.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.edit
import com.streamwizard.irl.power.PipePowerReadout
import com.streamwizard.irl.power.PipePowerSwitches

/**
 * Debug builds only (SWIRL-476): sets the pipeline power test switches from adb, for unattended
 * runs. Applies at the next stream start (encoder switches at the next encoder start). Only
 * callers with `DUMP` (adb shell) may send it.
 *
 * ```
 * adb shell am broadcast -n com.streamwizard.irl/.debug.PipePowerReceiver \
 *   --es bitrate_mode vbr --ez realtime_priority false --ez low_latency false \
 *   --ez operating_rate true --ei keyframe_interval_s 3600 --es wifi_lock none \
 *   --ez sustained_performance true --ez overlay_repaint_on_change true \
 *   --ei probe_interval_ms 1000 --ez audio_copies false --ei wake_quantum_us 2000 \
 *   --ez standby_silent true --ez cellular_on_demand true
 * adb shell am broadcast -n com.streamwizard.irl/.debug.PipePowerReceiver --ez reset true
 * ```
 *
 * `bitrate_mode`: default, cbr, vbr. `wifi_lock`: low_latency, high_perf, none.
 * `keyframe_interval_s`: 0 (today's 2 s) .. 3600. `probe_interval_ms`: 0 (default) .. 60000.
 * `wake_quantum_us`: -1 (default) .. 1000000. The rest: true/false. `reset true` clears all
 * first. Unknown keys and bad values are logged and ignored ([PipePowerSwitches.coerce]);
 * numbers and booleans may also come as strings (`--es`).
 */
class PipePowerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val extras = intent.extras
        // `--ez reset true` or `--es reset true`, like the other keys.
        @Suppress("DEPRECATION")
        val reset = extras?.get("reset").let { it == true || (it as? String)?.trim()?.lowercase() == "true" }
        PipePowerSwitches.prefs(context).edit {
            if (reset) clear()
            for (key in extras?.keySet().orEmpty() - "reset") {
                @Suppress("DEPRECATION")
                val raw = extras?.get(key)
                when (val v = PipePowerSwitches.coerce(key, raw)) {
                    is Boolean -> putBoolean(key, v)
                    is Int -> putInt(key, v)
                    is String -> putString(key, v)
                    else -> Log.w(PipePowerReadout.TAG, "ignored adb extra $key=$raw (unknown key or bad value)")
                }
            }
        }
        Log.i(PipePowerReadout.TAG, "switches set over adb: ${PipePowerSwitches.read(context).line()}")
    }
}
