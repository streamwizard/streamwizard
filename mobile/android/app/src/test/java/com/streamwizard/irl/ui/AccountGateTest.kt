package com.streamwizard.irl.ui

import com.streamwizard.irl.auth.SIGNED_OUT_NOTICE
import com.streamwizard.irl.net.AccountStatusResult
import com.streamwizard.irl.net.DeleteAccountResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-429: the web-setup gate fails open and never leaves a running stream. */
class AccountGateTest {

    @Test
    fun `only web_setup false blocks`() {
        assertTrue(needsWebSetup(AccountStatusResult.Ok(webSetup = false)))
        assertFalse(needsWebSetup(AccountStatusResult.Ok(webSetup = true)))
        assertFalse(needsWebSetup(AccountStatusResult.Failure))
        assertFalse(needsWebSetup(AccountStatusResult.NotSignedIn))
    }

    @Test
    fun `a running stream is never switched away`() {
        assertTrue(showWebSetup(needsWebSetup = true, streamRunning = false))
        assertFalse(showWebSetup(needsWebSetup = true, streamRunning = true))
        assertFalse(showWebSetup(needsWebSetup = false, streamRunning = false))
    }

    @Test
    fun `delete signs out with the matching notice, a failure does not`() = runTest {
        val notices = mutableListOf<String>()
        assertTrue(deleteAccountAndSignOut({ DeleteAccountResult.Deleted }) { notices += it })
        assertTrue(deleteAccountAndSignOut({ DeleteAccountResult.NotSignedIn }) { notices += it })
        assertFalse(deleteAccountAndSignOut({ DeleteAccountResult.Failure }) { notices += it })
        assertEquals(listOf(ACCOUNT_DELETED_NOTICE, SIGNED_OUT_NOTICE), notices)
    }

    @Test
    fun `leaving the tab mid-delete does not cancel the delete or the sign-out`() = runTest {
        val answer = CompletableDeferred<DeleteAccountResult>()
        val notices = mutableListOf<String>()
        val job = launch { deleteAccountAndSignOut({ answer.await() }) { notices += it } }
        runCurrent()
        job.cancel()
        answer.complete(DeleteAccountResult.Deleted)
        advanceUntilIdle()
        assertEquals(listOf(ACCOUNT_DELETED_NOTICE), notices)
    }
}
