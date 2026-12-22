package com.streamwizard.irl.overlay

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * The canvas's "Refresh overlays" (SWIRL-515), process-wide: each [reload] bumps [tick], and every
 * overlay page that follows it loads again, the phone's ([OverlayWebView]) and the stream's
 * ([StreamOverlayOwner.reload]). Pages compare against the tick they started with, so only a
 * change counts.
 */
internal object OverlayReloads {
    private val _tick = MutableStateFlow(0)
    val tick: StateFlow<Int> = _tick.asStateFlow()

    fun reload() = _tick.update { it + 1 }
}
