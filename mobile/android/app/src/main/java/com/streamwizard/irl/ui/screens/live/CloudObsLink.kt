package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.obs.ObsSocket
import com.streamwizard.irl.obs.obsSceneEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The one owner of the Cloud OBS socket and its events (SWIRL-50): open while (the live view is
 * started or the stream runs) and Cloud OBS runs and someone is signed in, so the notification's
 * scene buttons work with the screen locked. One [CloudObsScenes.follow] at a time.
 * While the stream runs without the live view (which asks itself), it runs [poll], so
 * [obsRunning] stays current with the screen locked: an OBS start or stop meanwhile counts.
 * [socket] is made on first open, on the main thread; [scope] is main-thread confined.
 */
class CloudObsLink(
    private val socket: () -> ObsSocket,
    private val scenes: CloudObsScenes,
    obsRunning: Flow<Boolean>,
    signedIn: Flow<Boolean>,
    /** [CloudObsControl.poll]: asks the Cloud OBS state until cancelled. */
    poll: suspend () -> Unit,
    scope: CoroutineScope,
) {
    /** Screens that need the socket now: the live view, the settings' privacy scene row (SWIRL-51). */
    private val views = MutableStateFlow(0)
    private val liveView = views.map { it > 0 }
    private val streaming = MutableStateFlow(false)

    /** The live view shows or the stream runs, and someone is signed in: what else listens then follows it. */
    val inUse: Flow<Boolean> = combine(liveView, streaming, signedIn) { view, stream, signed -> (view || stream) && signed }.distinctUntilChanged()

    init {
        scope.launch {
            combine(liveView, streaming, obsRunning, signedIn) { view, stream, running, signed -> (view || stream) && running && signed }
                .distinctUntilChanged()
                .collectLatest { open -> if (open) follow(socket()) }
        }
        scope.launch {
            combine(liveView, streaming, signedIn) { view, stream, signed -> stream && !view && signed }
                .distinctUntilChanged()
                .collectLatest { if (it) poll() }
        }
    }

    /** The live view (or another screen with the scene list) is started (true) or stopped; counted. */
    fun liveViewStarted(started: Boolean) {
        views.update { (it + if (started) 1 else -1).coerceAtLeast(0) }
    }

    /** The streaming service is in the foreground (true) or left it. */
    fun streaming(on: Boolean) {
        streaming.value = on
    }

    private suspend fun follow(socket: ObsSocket) {
        socket.start()
        try {
            coroutineScope {
                launch { scenes.reloadOnConnect(socket.connected) }
                scenes.follow(socket.events.mapNotNull(::obsSceneEvent))
            }
        } finally {
            socket.stop()
        }
    }
}
