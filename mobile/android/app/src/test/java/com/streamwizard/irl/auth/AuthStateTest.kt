package com.streamwizard.irl.auth

import io.github.jan.supabase.auth.status.RefreshFailureCause
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserSession
import java.io.IOException
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AuthStateTest {

    private val user = UserInfo(
        aud = "authenticated",
        id = "user-1",
        email = "me@example.com",
        userMetadata = buildJsonObject {
            put("full_name", JsonPrimitive("CoolStreamer"))
            put("preferred_username", JsonPrimitive("coolstreamer"))
        },
    )
    private val authenticated = SessionStatus.Authenticated(
        UserSession(accessToken = "a", refreshToken = "r", expiresIn = 3600, tokenType = "bearer", user = user),
    )
    private val signedIn = AuthState.SignedIn(AccountUser("user-1", "CoolStreamer", "me@example.com"))

    @Test
    fun `initializing stays initializing until resolved`() {
        assertEquals(AuthState.Initializing, reduceAuthState(AuthState.Initializing, SessionStatus.Initializing))
    }

    @Test
    fun `authenticated maps to signed in with the Twitch display name`() {
        assertEquals(signedIn, reduceAuthState(AuthState.Initializing, authenticated))
    }

    @Test
    fun `not authenticated maps to signed out`() {
        assertEquals(AuthState.SignedOut, reduceAuthState(AuthState.Initializing, SessionStatus.NotAuthenticated()))
        assertEquals(AuthState.SignedOut, reduceAuthState(signedIn, SessionStatus.NotAuthenticated(isSignOut = true)))
    }

    @Test
    fun `initializing after resolution keeps the previous state`() {
        // supabase-kt re-enters Initializing when the app goes to the background.
        assertEquals(signedIn, reduceAuthState(signedIn, SessionStatus.Initializing))
        assertEquals(AuthState.SignedOut, reduceAuthState(AuthState.SignedOut, SessionStatus.Initializing))
    }

    @Test
    fun `refresh failure keeps the user signed in`() {
        val failure = SessionStatus.RefreshFailure(RefreshFailureCause.NetworkError(IOException("offline")))
        assertEquals(signedIn, reduceAuthState(signedIn, failure))
        assertEquals(AuthState.SignedIn(user = null), reduceAuthState(AuthState.Initializing, failure))
    }

    @Test
    fun `display name prefers Twitch metadata then falls back to email`() {
        val meta = buildJsonObject { put("preferred_username", JsonPrimitive("login")) }
        assertEquals("login", displayNameOf(meta, "me@example.com"))
        assertEquals("me@example.com", displayNameOf(buildJsonObject { }, "me@example.com"))
        assertEquals("me@example.com", displayNameOf(buildJsonObject { put("full_name", JsonPrimitive(" ")) }, "me@example.com"))
        assertNull(displayNameOf(null, null))
    }

    @Test
    fun `avatar url comes from avatar_url or picture and must be https`() {
        val url = "https://static-cdn.jtvnw.net/me.png"
        assertEquals(url, avatarUrlOf(buildJsonObject { put("avatar_url", JsonPrimitive(url)) }))
        assertEquals(url, avatarUrlOf(buildJsonObject { put("picture", JsonPrimitive(url)) }))
        assertNull(avatarUrlOf(buildJsonObject { put("avatar_url", JsonPrimitive("http://x/me.png")) }))
        assertNull(avatarUrlOf(null))
    }

    @Test
    fun `user without name or email shows the user id`() {
        assertEquals("user-2", UserInfo(aud = "authenticated", id = "user-2").toAccountUser().displayName)
    }
}
