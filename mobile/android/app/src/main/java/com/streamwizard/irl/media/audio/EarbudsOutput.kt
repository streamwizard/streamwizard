package com.streamwizard.irl.media.audio

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaRouter
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

/*
 * Earbuds (SWIRL-359): with none in, an overlay that plays on the phone ("Only me" or "Both") plays
 * on the speaker and the mic hears it; the overlay mixer warns then (SWIRL-363).
 */

// shortcut: a Bluetooth speaker also reports A2DP and counts as earbuds, so no speaker warning shows for it; upgrade if streamers use one.
private val EARBUDS_TYPES = setOf(
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_HEARING_AID,
)

/** An output device of this [AudioDeviceInfo] type counts as earbuds. */
internal fun isEarbudsOutput(type: Int): Boolean = type in EARBUDS_TYPES

/** Media goes to earbuds only when every device it is routed to is earbuds (none: not). */
internal fun earbudsRouted(routedTypes: List<Int>): Boolean = routedTypes.isNotEmpty() && routedTypes.all(::isEarbudsOutput)

/** Whether media plays through earbuds right now. */
internal fun earbudsRoutedNow(context: Context): Boolean {
    val audio = context.getSystemService(AudioManager::class.java) ?: return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val media = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
        return earbudsRouted(audio.getAudioDevicesForAttributes(media).map { it.type })
    }
    // shortcut: below Android 13 connected earbuds count even when media is switched to the speaker; upgrade if such phones matter.
    return audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { isEarbudsOutput(it.type) }
}

/** After "becoming noisy" the route still reads as earbuds for a moment: count as not routed this long. */
internal const val NOISY_HOLD_MS = 2_000L

/** [routed], except false within [NOISY_HOLD_MS] after a "becoming noisy" at [noisyAtMs] (null: none yet). */
internal fun earbudsAfterNoisy(routed: Boolean, noisyAtMs: Long?, nowMs: Long): Boolean =
    routed && (noisyAtMs == null || nowMs - noisyAtMs >= NOISY_HOLD_MS)

/** [earbudsRoutedNow], following plug, unplug, media route changes and each screen start while composed. */
@Composable
internal fun rememberEarbudsConnected(): Boolean {
    val context = LocalContext.current.applicationContext
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var connected by remember { mutableStateOf(earbudsRoutedNow(context)) }
    DisposableEffect(context, lifecycle) {
        val watch = EarbudsWatch(context) { connected = it }
        // The state may be stale after the background; adding it to a started screen re-checks at once.
        val starts = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_START) watch.recheck() }
        watch.start()
        lifecycle.addObserver(starts)
        onDispose {
            lifecycle.removeObserver(starts)
            watch.stop()
        }
    }
    return connected
}

/**
 * Tells [onChange] whether media goes to earbuds ([earbudsRoutedNow]) on plug, unplug and media
 * route changes, and false at once on "becoming noisy" (held [NOISY_HOLD_MS]). Main thread;
 * [start] once, then [stop].
 */
internal class EarbudsWatch(private val context: Context, private val onChange: (Boolean) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private var noisyAt: Long? = null
    private val endOfHold = Runnable { recheck() }
    private val audio = context.getSystemService(AudioManager::class.java)
    private val router = context.getSystemService(MediaRouter::class.java)

    // Registering reports every attached device once more through onAudioDevicesAdded.
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) = recheck()

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) = recheck()
    }

    // Media switched between earbuds and speaker without a device coming or going.
    private val routes = object : MediaRouter.SimpleCallback() {
        override fun onRouteSelected(router: MediaRouter, type: Int, info: MediaRouter.RouteInfo) = recheck()

        override fun onRouteUnselected(router: MediaRouter, type: Int, info: MediaRouter.RouteInfo) = recheck()

        override fun onRouteChanged(router: MediaRouter, info: MediaRouter.RouteInfo) = recheck()
    }

    // Sent before the output moves to the speaker: report false at once (the speaker warning shows) and hold it, then re-check once.
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            noisyAt = SystemClock.elapsedRealtime()
            onChange(false)
            main.removeCallbacks(endOfHold)
            main.postDelayed(endOfHold, NOISY_HOLD_MS)
        }
    }

    fun start() {
        audio?.registerAudioDeviceCallback(devices, main)
        router?.addCallback(MediaRouter.ROUTE_TYPE_LIVE_AUDIO, routes)
        ContextCompat.registerReceiver(context, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun stop() {
        main.removeCallbacks(endOfHold)
        audio?.unregisterAudioDeviceCallback(devices)
        router?.removeCallback(routes)
        context.unregisterReceiver(noisy)
    }

    fun recheck() = onChange(earbudsAfterNoisy(earbudsRoutedNow(context), noisyAt, SystemClock.elapsedRealtime()))
}
