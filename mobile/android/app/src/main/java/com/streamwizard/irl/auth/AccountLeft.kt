package com.streamwizard.irl.auth

/**
 * Says when the account that was signed in is gone from this phone, so its data goes too.
 *
 * A start that could not read the stored session (the Keystore failed) also shows as signed out,
 * but the session is still stored and the next start signs in again: the data stays. Whoever signs
 * in over it may be another account, so the data goes then.
 */
internal class AccountLeft {
    private var previous: AuthState? = null
    private var unread = false

    /** Feed every new state; [sessionStored]: a session is still stored on the phone. */
    fun update(state: AuthState, sessionStored: Boolean): Boolean {
        val signedInOver = unread && state is AuthState.SignedIn
        unread = state == AuthState.SignedOut && previous !is AuthState.SignedIn && sessionStored
        previous = state
        return signedInOver || (state == AuthState.SignedOut && !unread)
    }
}
