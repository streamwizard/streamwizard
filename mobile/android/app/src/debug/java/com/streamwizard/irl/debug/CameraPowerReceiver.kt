package com.streamwizard.irl.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.edit
import com.streamwizard.irl.media.camera.CameraPowerSwitches

/**
 * Debug builds only (SWIRL-475): sets the camera power test switches from adb, for unattended
 * runs. Applies at the next camera start. Only callers with `DUMP` (adb shell) may send it.
 *
 * ```
 * adb shell am broadcast -n com.streamwizard.irl/.debug.CameraPowerReceiver \
 *   --es capture_style video_call --ei pre_live_fps 15 --ez no_encoder_before_live true \
 *   --ez live_hdr_off true --ez physical_main true --ez drop_hidden_preview true
 * adb shell am broadcast -n com.streamwizard.irl/.debug.CameraPowerReceiver --ez reset true
 * ```
 *
 * `capture_style`: today, video_call, preview. `pre_live_fps`: 0 (same as the stream) .. 60.
 * The rest: true/false. `reset true` clears all first. Unknown keys and bad values are logged and
 * ignored ([CameraPowerSwitches.coerce]); numbers and booleans may also come as strings (`--es`).
 */
class CameraPowerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val extras = intent.extras
        CameraPowerSwitches.prefs(context).edit {
            if (intent.getBooleanExtra("reset", false)) clear()
            for (key in extras?.keySet().orEmpty() - "reset") {
                @Suppress("DEPRECATION")
                val raw = extras?.get(key)
                when (val v = CameraPowerSwitches.coerce(key, raw)) {
                    is Boolean -> putBoolean(key, v)
                    is Int -> putInt(key, v)
                    is String -> putString(key, v)
                    else -> Log.w("CamPower", "ignored adb extra $key=$raw (unknown key or bad value)")
                }
            }
        }
        Log.i("CamPower", "switches set over adb: ${CameraPowerSwitches.read(context)}")
    }
}
