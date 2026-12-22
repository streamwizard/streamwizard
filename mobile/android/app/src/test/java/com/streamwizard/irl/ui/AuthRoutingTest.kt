package com.streamwizard.irl.ui

import com.streamwizard.irl.auth.AccountUser
import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthRoutingTest {

    private val signedIn = AuthState.SignedIn(AccountUser("id", "name", null))

    @Test
    fun `start route follows the session status`() {
        assertNull(startRouteFor(AuthState.Initializing))
        assertEquals(Routes.HOME, startRouteFor(signedIn))
        assertEquals(Routes.HOME, startRouteFor(AuthState.SignedIn(user = null)))
        assertEquals(Routes.LOGIN, startRouteFor(AuthState.SignedOut))
    }

    @Test
    fun `signing in on the login screen goes home`() {
        assertEquals(Routes.HOME, redirectFor(signedIn, Routes.LOGIN))
    }

    @Test
    fun `signed in on home or settings stays`() {
        assertNull(redirectFor(signedIn, Routes.HOME))
        assertNull(redirectFor(signedIn, Routes.SETTINGS))
    }

    @Test
    fun `signing out anywhere else returns to login`() {
        assertEquals(Routes.LOGIN, redirectFor(AuthState.SignedOut, Routes.SETTINGS))
        assertEquals(Routes.LOGIN, redirectFor(AuthState.SignedOut, Routes.HOME))
        assertNull(redirectFor(AuthState.SignedOut, Routes.LOGIN))
    }

    @Test
    fun `no redirect while initializing or before the graph is shown`() {
        assertNull(redirectFor(AuthState.Initializing, Routes.HOME))
        assertNull(redirectFor(AuthState.SignedOut, null))
    }

    @Test
    fun `signing out while a stream runs stays on the current screen`() {
        assertNull(redirectFor(AuthState.SignedOut, Routes.STREAM_TEST, streamRunning = true))
        assertNull(redirectFor(AuthState.SignedOut, Routes.SETTINGS, streamRunning = true))
    }

    @Test
    fun `once the stream has stopped the sign-out returns to login`() {
        assertEquals(Routes.LOGIN, redirectFor(AuthState.SignedOut, Routes.STREAM_TEST, streamRunning = false))
    }

    @Test
    fun `signing in still leaves login while a stream runs`() {
        assertEquals(Routes.HOME, redirectFor(signedIn, Routes.LOGIN, streamRunning = true))
    }

    @Test
    fun `a stream runs while starting, streaming or stopping`() {
        assertFalse(streamRunning(StreamState()))
        assertFalse(streamRunning(StreamState(phase = StreamPhase.GETTING_SESSION)))
        assertFalse(streamRunning(StreamState(phase = StreamPhase.READY)))
        assertFalse("only the session end is left", streamRunning(StreamState(endingSessions = 1)))
        assertTrue(streamRunning(StreamState(phase = StreamPhase.STARTING)))
        assertTrue(streamRunning(StreamState(phase = StreamPhase.STREAMING)))
        assertTrue(streamRunning(StreamState(phase = StreamPhase.STOPPING)))
    }

    @Test
    fun `the stream screen opens only while live, signed in and not already shown`() {
        assertTrue(opensLiveFor(Routes.HOME, live = true))
        assertTrue(opensLiveFor(Routes.SETTINGS, live = true))
        assertFalse(opensLiveFor(Routes.HOME, live = false))
        assertFalse(opensLiveFor(Routes.LOGIN, live = true))
        assertFalse(opensLiveFor(Routes.LIVE, live = true))
        assertFalse("no graph yet", opensLiveFor(null, live = true))
    }
}
