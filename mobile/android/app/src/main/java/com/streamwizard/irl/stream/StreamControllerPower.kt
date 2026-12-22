package com.streamwizard.irl.stream

import kotlinx.coroutines.flow.update

/**
 * The power guard's banner (SWIRL-124, [PowerGuard]). [capKbps]: unused since SWIRL-350 (heat no
 * longer caps the bitrate, the guard always passes null); it would lower the streamer's maximum for
 * this stream only ([StreamState.videoMaxKbps]). Main thread.
 */
internal fun StreamController.setPowerLimits(capKbps: Int?, warning: PowerWarning?) {
    val before = _state.value
    if (before.powerCapKbps == capKbps && before.powerWarning == warning) return
    _state.update { it.copy(powerCapKbps = capKbps, powerWarning = warning) }
    if (before.powerCapKbps == capKbps) return
    stream?.uplink?.setStreamerMax(_state.value.videoMaxKbps)
    log("power cap ${capKbps?.let { "$it kbit/s" } ?: "off"}${if (stream != null) " (live)" else ""}")
}

/** The power guard's heat for the phone chip (SWIRL-350, [StreamState.powerHeat]). Main thread. */
internal fun StreamController.setPowerHeat(status: Int) = _state.update { it.copy(powerHeat = status) }
