package com.streamwizard.irl.auth

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountLeftTest {
    private val account = AccountLeft()
    private val signedIn = AuthState.SignedIn(null)

    @Test
    fun `a sign-out while running and a start with no session stored`() {
        assertFalse(account.update(AuthState.Initializing, sessionStored = true))
        assertFalse(account.update(signedIn, sessionStored = true))
        assertTrue(account.update(AuthState.SignedOut, sessionStored = false))
        assertFalse("the next account", account.update(signedIn, sessionStored = true))

        val start = AccountLeft()
        start.update(AuthState.Initializing, sessionStored = false)
        assertTrue(start.update(AuthState.SignedOut, sessionStored = false))
    }

    @Test
    fun `a start that could not read the stored session keeps the data until someone signs in`() {
        account.update(AuthState.Initializing, sessionStored = true)
        assertFalse(account.update(AuthState.SignedOut, sessionStored = true))
        assertTrue("maybe another account", account.update(signedIn, sessionStored = true))
        assertTrue("and a normal sign-out after that", account.update(AuthState.SignedOut, sessionStored = false))
    }

    @Test
    fun `a sign-out while running counts even when a session is stored again already`() {
        account.update(signedIn, sessionStored = true)
        assertTrue(account.update(AuthState.SignedOut, sessionStored = true))
    }
}
