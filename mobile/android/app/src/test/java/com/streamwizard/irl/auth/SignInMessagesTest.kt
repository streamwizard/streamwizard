package com.streamwizard.irl.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInMessagesTest {

    private val signedIn = AuthState.SignedIn(AccountUser("user-1", "CoolStreamer", null))

    @Test
    fun `cancel on Twitch goes back to idle without an error`() {
        assertEquals(SignInStatus.Idle, callbackErrorStatus("access_denied", "The user denied access"))
        assertEquals(SignInStatus.Idle, callbackErrorStatus("access_denied", null))
    }

    @Test
    fun `outage codes get the outage copy and the code last`() {
        val outage = "Twitch sign-in is not working right now. Try again in a few minutes. If it keeps failing, post this in Discord: "
        assertEquals(SignInStatus.Failed(outage + "server_error"), callbackErrorStatus("server_error", "Server error"))
        assertEquals(SignInStatus.Failed(outage + "temporarily_unavailable"), callbackErrorStatus("temporarily_unavailable", null))
    }

    @Test
    fun `other known codes get the generic copy and the code last`() {
        assertEquals(
            SignInStatus.Failed("Twitch sign-in did not finish. Try again. If it keeps failing, post this in Discord: invalid_request"),
            callbackErrorStatus("invalid_request", "anything"),
        )
    }

    @Test
    fun `callback text never reaches the screen`() {
        val generic = SignInStatus.Failed("Twitch sign-in did not finish. Try again.")
        assertEquals(generic, callbackErrorStatus(null, "Your account is locked. Call +1 555 0100 to unlock it."))
        assertEquals(generic, callbackErrorStatus("call_support_at_evil_example", "Visit evil.example"))
        assertEquals(generic, callbackErrorStatus("", null))
    }

    @Test
    fun `a sign-in the database refuses says why`() {
        assertEquals(
            SignInStatus.Failed(
                "The email address on this Twitch account belongs to a StreamWizard account with another Twitch channel, " +
                    "and an account has one channel. Log in to Twitch with that channel, or give this Twitch account " +
                    "its own email address at Twitch, then try again.",
            ),
            callbackErrorStatus("server_error", "second_twitch_account"),
        )
        assertEquals(
            SignInStatus.Failed(
                "We can't tell which StreamWizard account belongs to this Twitch account, so we didn't log you in. " +
                    "Open a ticket in our Discord and we'll sort it out.",
            ),
            callbackErrorStatus("server_error", "other_sign_in_method"),
        )
    }

    @Test
    fun `a refusal counts only as the whole description, with an error`() {
        val generic = SignInStatus.Failed("Twitch sign-in did not finish. Try again.")
        assertEquals(generic, callbackErrorStatus(null, "second_twitch_account"))
        assertEquals(generic, callbackErrorStatus("other", "second_twitch_account, call +1 555 0100"))
        assertEquals(SignInStatus.Idle, callbackErrorStatus("access_denied", "second_twitch_account"))
    }

    @Test
    fun `callback without error has no status`() {
        assertNull(callbackErrorStatus(null, null))
    }

    @Test
    fun `offline failure says no internet`() {
        assertEquals(SignInStatus.Failed(NO_INTERNET_MESSAGE), signInFailure(online = false, "Could not open the Twitch sign-in page."))
    }

    @Test
    fun `online failure keeps its message`() {
        val msg = "Sign-in could not be completed. Please try again."
        assertEquals(SignInStatus.Failed(msg), signInFailure(online = true, msg))
    }

    @Test
    fun `session lost while signed in without own sign-out is automatic`() {
        assertTrue(isAutomaticSignOut(signedIn, isSignOut = true, ownSignOut = false))
        assertTrue(isAutomaticSignOut(AuthState.SignedIn(null), isSignOut = false, ownSignOut = false))
    }

    @Test
    fun `session revoked while the app was closed is automatic at cold start`() {
        assertTrue(isAutomaticSignOut(AuthState.Initializing, isSignOut = true, ownSignOut = false))
    }

    @Test
    fun `fresh install with nothing stored shows no notice`() {
        assertFalse(isAutomaticSignOut(AuthState.Initializing, isSignOut = false, ownSignOut = false))
    }

    @Test
    fun `own sign-out or loading retry clear shows no notice`() {
        assertFalse(isAutomaticSignOut(signedIn, isSignOut = true, ownSignOut = true))
        assertFalse(isAutomaticSignOut(AuthState.Initializing, isSignOut = true, ownSignOut = true))
    }

    @Test
    fun `retry never clears a stored session`() {
        assertFalse(retryClearsSession(stored = true, stillInitializing = true))
        assertFalse(retryClearsSession(stored = true, stillInitializing = false))
    }

    @Test
    fun `retry clears only with nothing stored while still initializing`() {
        assertTrue(retryClearsSession(stored = false, stillInitializing = true))
        assertFalse(retryClearsSession(stored = false, stillInitializing = false))
    }

    @Test
    fun `already signed out shows no new notice`() {
        assertFalse(isAutomaticSignOut(AuthState.SignedOut, isSignOut = true, ownSignOut = false))
    }

    /** SWIRL-429: sign-out after an account delete leaves a notice on the login screen. */
    @Test
    fun `sign-out status is the notice when given, else idle`() {
        assertEquals(SignInStatus.Idle, signedOutStatus(null))
        assertEquals(SignInStatus.Notice("Your account was deleted."), signedOutStatus("Your account was deleted."))
    }
}
