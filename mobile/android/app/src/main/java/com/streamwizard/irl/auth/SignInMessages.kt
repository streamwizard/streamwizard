package com.streamwizard.irl.auth

/** Sign-in messages and the pure decisions behind them (SWIRL-372). */
internal const val NO_INTERNET_MESSAGE = "No internet. Check your connection and try again."
internal const val SIGNED_OUT_NOTICE = "You were signed out. Sign in again."

/** OAuth error Supabase passes on when the user cancels on Twitch's consent page. */
private const val ACCESS_DENIED = "access_denied"

/** OAuth 2.0 error codes (RFC 6749 4.1.2.1) that mean the other side is down, not the request. */
private val OUTAGE_ERRORS = setOf("server_error", "temporarily_unavailable")

/** The other RFC 6749 codes: shown as the support code. Anything else is never put on screen. */
private val KNOWN_ERRORS = OUTAGE_ERRORS + setOf("invalid_request", "unauthorized_client", "unsupported_response_type", "invalid_scope")

/**
 * Status for an OAuth callback's error parameters, or null when it carries none. A cancel on
 * Twitch is not an error: back to [SignInStatus.Idle]. Any app or web page can open the callback,
 * so its text never reaches the screen (SWIRL-501): fixed copy, plus the code only when known.
 */
internal fun callbackErrorStatus(error: String?, description: String?): SignInStatus? = when {
    error == ACCESS_DENIED -> SignInStatus.Idle
    error == null && description == null -> null
    else -> SignInStatus.Failed(callbackErrorMessage(error))
}

private fun callbackErrorMessage(error: String?): String {
    val text = if (error in OUTAGE_ERRORS) {
        "Twitch sign-in is not working right now. Try again in a few minutes."
    } else {
        "Twitch sign-in did not finish. Try again."
    }
    return if (error in KNOWN_ERRORS) "$text If it keeps failing, post this in Discord: $error" else text
}

/** A failed sign-in step: [message] when online, otherwise the no-internet hint. */
internal fun signInFailure(online: Boolean, message: String) =
    SignInStatus.Failed(if (online) message else NO_INTERNET_MESSAGE)

/**
 * Loading "Retry" clears the status (to Login) only with nothing stored and the status still
 * Initializing. A stored session is never touched: its start-up refresh may still be running.
 */
internal fun retryClearsSession(stored: Boolean, stillInitializing: Boolean): Boolean = !stored && stillInitializing

/**
 * For a `NotAuthenticated` status after [previous]: true when the session ended without the app
 * asking for it ([ownSignOut]: the user's sign-out or the loading retry's clear), e.g. a revoked
 * refresh token. From Initializing only a cleared session ([isSignOut]) counts: a fresh install
 * (nothing stored) is not a sign-out. Already signed out: nothing new.
 */
internal fun isAutomaticSignOut(previous: AuthState, isSignOut: Boolean, ownSignOut: Boolean): Boolean = when {
    ownSignOut -> false
    previous is AuthState.SignedIn -> true
    previous is AuthState.Initializing -> isSignOut
    else -> false
}
