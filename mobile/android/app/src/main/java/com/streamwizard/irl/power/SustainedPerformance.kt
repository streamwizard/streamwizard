package com.streamwizard.irl.power

import android.os.PowerManager
import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import com.streamwizard.irl.ui.screens.findActivity

/**
 * SWIRL-476 switch 7 (debug builds): while shown (the app shows it while a stream runs), the
 * activity's window asks for sustained performance mode where the phone supports it. Read when
 * the stream starts. The platform applies it only while that window is in front.
 */
@Composable
fun SustainedPerformanceWhileLive() {
    val context = LocalContext.current
    DisposableEffect(context) {
        val window = context.findActivity()?.window
        val on = PipePowerSwitches.read(context).sustainedPerformance
        val supported = context.getSystemService(PowerManager::class.java)?.isSustainedPerformanceModeSupported == true
        val apply = on && supported && window != null
        PipePowerReadout.sustained = if (!on) "off" else if (apply) "on" else "unsupported"
        if (on) Log.i(PipePowerReadout.TAG, "sustained performance mode: supported=$supported window=${window != null}")
        if (apply) window?.setSustainedPerformanceMode(true)
        onDispose {
            if (apply) window?.setSustainedPerformanceMode(false)
            PipePowerReadout.sustained = "off"
        }
    }
}
