package com.streamwizard.irl.ui

import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState

object Routes {
    const val LOGIN = "login"
    const val HOME = "home"
    const val SETTINGS = "settings"
    const val SESSION_DEBUG = "session-debug"
    const val CAMERA_TEST = "camera-test"
    const val STREAM_TEST = "stream-test"
    const val EVENT_LOG = "event-log"
    const val LIVE = "live"

    /** Battery help before the first stream (SWIRL-303): its button goes live. */
    const val BATTERY_HELP = "battery-help"

    /** The same help from Settings: its button goes back. */
    const val BATTERY_HELP_SETTINGS = "battery-help-settings"

    /** Relay mode (SWIRL-72): this phone forwards a camera phone over its mobile data. */
    const val RELAY_MODE = "relay-mode"

    /** "Send diagnostics to StreamWizard" (SWIRL-497): the confirm screen, made fresh on every open. */
    const val SEND_DIAGNOSTICS = "send-diagnostics"

}

/** Start destination for a resolved auth state; null while the session is still loading. */
fun startRouteFor(state: AuthState): String? = when (state) {
    AuthState.Initializing -> null
    is AuthState.SignedIn -> Routes.HOME
    AuthState.SignedOut -> Routes.LOGIN
}

/**
 * Where to go (with the back stack cleared) when the auth state changes while [currentRoute]
 * is shown, or null to stay.
 *
 * While [streamRunning] (SWIRL-94) a sign-out does not leave the current screen: Login would take
 * the Stream test screen (and its Stop) away while the stream keeps going. The Stream test screen
 * shows a banner instead; once the stream has stopped, this returns Login again.
 */
fun redirectFor(state: AuthState, currentRoute: String?, streamRunning: Boolean = false): String? = when (state) {
    AuthState.Initializing -> null
    is AuthState.SignedIn -> if (currentRoute == Routes.LOGIN) Routes.HOME else null
    AuthState.SignedOut ->
        if (!streamRunning && currentRoute != null && currentRoute != Routes.LOGIN) Routes.LOGIN else null
}

/**
 * Whether the notification's tap or a fresh start opens the stream screen (SWIRL-365): only while
 * [live] (starting or streaming, not stopping), signed in, and not already on it.
 */
fun opensLiveFor(currentRoute: String?, live: Boolean): Boolean =
    live && currentRoute != null && currentRoute != Routes.LOGIN && currentRoute != Routes.LIVE

/** Whether a stream is running for [redirectFor]: starting, streaming or stopping. */
fun streamRunning(state: StreamState): Boolean = state.isLive || state.phase == StreamPhase.STOPPING
