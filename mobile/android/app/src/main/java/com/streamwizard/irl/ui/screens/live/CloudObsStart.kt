package com.streamwizard.irl.ui.screens.live

import android.os.SystemClock
import com.streamwizard.irl.net.CloudObsStartResult
import com.streamwizard.irl.net.CloudObsState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** While a start is watched: asks this often until the server says running (SWIRL-415). */
internal const val CLOUD_OBS_START_POLL_MS = 3_000L

/** Right after a start the server may still read "off" for a few seconds; until then it is not a failure. */
internal const val CLOUD_OBS_START_GRACE_MS = 30_000L

/** A start is watched this long at most; then the normal pace again (boot takes 30–60 s). */
internal const val CLOUD_OBS_START_WATCH_MS = 180_000L

internal const val CLOUD_OBS_PLAN_ERROR = "Your Cloud OBS plan isn't active"
internal const val CLOUD_OBS_START_ERROR = "Couldn't start Cloud OBS"
internal const val CLOUD_OBS_FAILED_ERROR = "Cloud OBS didn't start"
internal const val CLOUD_OBS_KEY_ERROR = "Connect your Twitch account on the web first"

/** What the live view's chip and the Home tile show (SWIRL-414/415). */
data class CloudObsView(
    /** Null: unknown. STARTING also while a start is watched and the server lags behind. */
    val state: CloudObsState? = null,
    /** A start request is on its way. */
    val busy: Boolean = false,
    /** A short error after a failed start; cleared by the next start or a state other than off. */
    val error: String? = null,
    /** [error] was shown on a screen already: the live view's hint does not show it again. */
    val errorSeen: Boolean = false,
) {
    /** Only "off" offers the start, and never twice at once. */
    val canStart: Boolean get() = state == CloudObsState.OFF && !busy
}

internal enum class StartWatch { WATCHING, DONE, FAILED }

/** The server's [server] state [elapsedMs] after an accepted start. */
internal fun startWatch(server: CloudObsState, elapsedMs: Long): StartWatch = when {
    // First: after a long time away (nothing polls in the background) an "off" is no proof the start failed.
    elapsedMs >= CLOUD_OBS_START_WATCH_MS -> StartWatch.DONE
    server == CloudObsState.RUNNING || server == CloudObsState.NONE -> StartWatch.DONE
    server == CloudObsState.OFF && elapsedMs >= CLOUD_OBS_START_GRACE_MS -> StartWatch.FAILED
    else -> StartWatch.WATCHING
}

/**
 * The account's Cloud OBS for Home and the live view (one per process, so a start on Home still
 * shows "starting" on the live view). [poll] runs while a screen shows; [start] on a tap.
 * Main thread only: [poll], [start] and [scope] all run on it, so [startedAtMs] needs no lock.
 */
class CloudObsControl(
    private val load: suspend () -> CloudObsState?,
    private val requestStart: suspend () -> CloudObsStartResult,
    /** Outlives the screens, so leaving one mid-request does not cancel the start (the app's scope on Main). */
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = SystemClock::elapsedRealtime,
) {
    private val _view = MutableStateFlow(CloudObsView())
    val view: StateFlow<CloudObsView> = _view.asStateFlow()

    /** When the server accepted the start; null when no start is watched. */
    private var startedAtMs: Long? = null

    /**
     * Asks at once, then every [CLOUD_OBS_REFRESH_MS], every [CLOUD_OBS_START_POLL_MS] while a start
     * is watched. A failed ask (null) keeps the last state. Runs until cancelled.
     */
    suspend fun poll(): Nothing {
        while (true) {
            load()?.let(::onServer)
            // shortcut: a tap during the slow wait gets its first check up to 15 s later; the grace covers it.
            delay(if (startedAtMs != null) CLOUD_OBS_START_POLL_MS else CLOUD_OBS_REFRESH_MS)
        }
    }

    /** A tap on Start; null when the start is not offered (not off, or one is on its way). */
    fun start(): Job? {
        if (!_view.value.canStart) return null
        // Busy before the launch: a second tap in the same frame does nothing.
        _view.update { it.copy(busy = true, error = null) }
        return scope.launch {
            try {
                val result = requestStart()
                if (result is CloudObsStartResult.Accepted && result.state == CloudObsState.STARTING) startedAtMs = nowMs()
                _view.update {
                    when (result) {
                        is CloudObsStartResult.Accepted -> it.copy(state = result.state)
                        CloudObsStartResult.PlanRequired -> it.failed(CLOUD_OBS_PLAN_ERROR)
                        CloudObsStartResult.StreamKeyNotGranted -> it.failed(CLOUD_OBS_KEY_ERROR)
                        CloudObsStartResult.Failed -> it.failed(CLOUD_OBS_START_ERROR)
                    }
                }
            } finally {
                _view.update { it.copy(busy = false) }
            }
        }
    }

    /** A screen showed [CloudObsView.error]. */
    fun errorShown() = _view.update { it.copy(errorSeen = true) }

    private fun CloudObsView.failed(message: String) = copy(error = message, errorSeen = false)

    internal fun onServer(server: CloudObsState) {
        val since = startedAtMs
        val watch = if (since == null) StartWatch.DONE else startWatch(server, nowMs() - since)
        if (watch != StartWatch.WATCHING) startedAtMs = null
        _view.update {
            when (watch) {
                StartWatch.WATCHING -> it.copy(state = CloudObsState.STARTING)
                // Anything but "off" settles the last start's error (the plan may have been fixed meanwhile).
                StartWatch.DONE -> it.copy(state = server, error = it.error.takeIf { server == CloudObsState.OFF })
                StartWatch.FAILED -> it.copy(state = server).failed(CLOUD_OBS_FAILED_ERROR)
            }
        }
    }
}
