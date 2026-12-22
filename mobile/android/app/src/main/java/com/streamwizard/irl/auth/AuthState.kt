package com.streamwizard.irl.auth

import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserInfo
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Account details safe to show in the UI. Never holds tokens. */
data class AccountUser(
    val id: String,
    val displayName: String,
    val email: String?,
    /** Twitch profile picture (https), null when the account has none. */
    val avatarUrl: String? = null,
)

sealed interface AuthState {
    /** Session is still being loaded from storage at app start. */
    data object Initializing : AuthState

    /**
     * A session exists. [user] is null only if the stored session could not be refreshed yet
     * (e.g. offline at start-up) and no user is known; supabase-kt keeps retrying.
     */
    data class SignedIn(val user: AccountUser?) : AuthState

    data object SignedOut : AuthState
}

/** Login progress shown on the login screen. */
sealed interface SignInStatus {
    data object Idle : SignInStatus
    data object InProgress : SignInStatus
    data class Failed(val message: String) : SignInStatus

    /** Neutral information, not an error (e.g. the session ended on its own). */
    data class Notice(val message: String) : SignInStatus
}

/** The login status after our own sign-out: [notice] when given, else idle (SWIRL-429). */
internal fun signedOutStatus(notice: String?): SignInStatus = notice?.let { SignInStatus.Notice(it) } ?: SignInStatus.Idle

/**
 * Folds supabase-kt session statuses into [AuthState].
 *
 * The app turns off supabase-kt's lifecycle callbacks (which reset the status to `Initializing` on
 * every app stop); as a safeguard, after the first resolution an `Initializing` status still keeps
 * the previous state.
 * A `RefreshFailure` (network/server error while refreshing) keeps the user signed in.
 */
fun reduceAuthState(previous: AuthState, status: SessionStatus): AuthState = when (status) {
    SessionStatus.Initializing -> previous
    is SessionStatus.Authenticated ->
        AuthState.SignedIn(status.session.user?.toAccountUser() ?: (previous as? AuthState.SignedIn)?.user)
    is SessionStatus.NotAuthenticated -> AuthState.SignedOut
    is SessionStatus.RefreshFailure -> previous as? AuthState.SignedIn ?: AuthState.SignedIn(user = null)
}

fun UserInfo.toAccountUser() = AccountUser(
    id = id,
    displayName = displayNameOf(userMetadata, email) ?: id,
    email = email,
    avatarUrl = avatarUrlOf(userMetadata),
)

/** Same key the web app reads (`user_metadata.avatar_url`); only https, so no cleartext fetch. */
fun avatarUrlOf(metadata: JsonObject?): String? =
    listOf("avatar_url", "picture").firstNotNullOfOrNull { key ->
        (metadata?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.startsWith("https://") }
    }

/** Metadata keys, in order of preference, that Supabase fills from the Twitch profile. */
private val DISPLAY_NAME_KEYS = listOf("full_name", "preferred_username", "name", "nickname", "user_name")

/** Display name from the Twitch identity metadata, falling back to the email. */
fun displayNameOf(metadata: JsonObject?, email: String?): String? =
    DISPLAY_NAME_KEYS.firstNotNullOfOrNull { key ->
        (metadata?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
    } ?: email?.takeIf { it.isNotBlank() }
