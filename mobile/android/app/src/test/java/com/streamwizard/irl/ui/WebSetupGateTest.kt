package com.streamwizard.irl.ui

import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.streamwizard.irl.net.AccountStatusResult
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-429: the web-setup gate with a fake `GET /api/account`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WebSetupGateTest {
    @get:Rule
    val rule = createComposeRule()

    private val answers = ArrayDeque<AccountStatusResult>()
    private val asked = mutableListOf<String?>()
    private var signOuts = 0
    private val deleteAnswers = ArrayDeque<Boolean>()
    private var deletes = 0
    private var userId by mutableStateOf<String?>("user-1")
    private var streaming by mutableStateOf(false)

    private val owner = object : LifecycleOwner {
        val registry = LifecycleRegistry.createUnsafe(this)
        override val lifecycle: Lifecycle get() = registry
    }

    private fun show() {
        owner.registry.currentState = Lifecycle.State.RESUMED
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                val id = userId
                WebSetupGate(
                    userId = id,
                    streamRunning = streaming,
                    status = { asked += id; answers.removeFirst() },
                    onSignOut = { signOuts++ },
                    onDeleteAccount = { deletes++; deleteAnswers.removeFirst() },
                ) { Text("HOME") }
            }
        }
        rule.waitForIdle()
    }

    private fun backToForeground() {
        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE)
        owner.registry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME)
        rule.waitForIdle()
    }

    private val blockText = "Create your account on streamwizard.org first"

    @Test
    fun webSetupFalseBlocksAndCheckAgainLetsThrough() {
        answers += listOf(AccountStatusResult.Ok(false), AccountStatusResult.Ok(true))
        show()
        rule.onNodeWithText(blockText).assertExists()
        rule.onNodeWithText("HOME").assertDoesNotExist()
        rule.onNodeWithText("Check again").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("HOME").assertExists()
        backToForeground() // an Ok answer is not asked again
        assertEquals(2, asked.size)
    }

    @Test
    fun firstCheckHoldsHomeBackUntilAnswerOrTimeout() {
        val pending = kotlinx.coroutines.CompletableDeferred<AccountStatusResult>()
        rule.mainClock.autoAdvance = false
        owner.registry.currentState = Lifecycle.State.RESUMED
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                WebSetupGate(
                    userId = "user-1",
                    streamRunning = false,
                    status = { pending.await() },
                    onSignOut = {},
                    onDeleteAccount = { false },
                ) { Text("HOME") }
            }
        }
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText("HOME").assertDoesNotExist()
        rule.onNodeWithText(blockText).assertDoesNotExist()
        rule.mainClock.advanceTimeBy(FIRST_CHECK_WAIT_MS)
        rule.onNodeWithText("HOME").assertExists() // fails open after the wait
        pending.complete(AccountStatusResult.Ok(false))
        rule.mainClock.advanceTimeBy(100)
        rule.onNodeWithText(blockText).assertExists() // a late "false" still blocks
    }

    @Test
    fun deleteAccountFromTheBlockScreen() {
        answers += AccountStatusResult.Ok(false)
        deleteAnswers += listOf(false, true)
        show()
        rule.onNodeWithText("Delete account").performClick()
        rule.onNodeWithText("Cancel").performClick()
        rule.waitForIdle()
        assertEquals(0, deletes)
        rule.onNodeWithText("Delete account").performClick()
        rule.onNodeWithText("Delete everything").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Could not delete your account. Try again.").assertExists()
        rule.onNodeWithText("Delete account").performClick()
        rule.onNodeWithText("Delete everything").performClick()
        rule.waitForIdle()
        assertEquals(2, deletes)
        rule.onNodeWithText("Could not delete your account. Try again.").assertDoesNotExist()
    }

    @Test
    fun signOutButton() {
        answers += AccountStatusResult.Ok(false)
        show()
        rule.onNodeWithText("Sign out").performClick()
        assertEquals(1, signOuts)
    }

    @Test
    fun failureLetsThroughAndChecksAgainOnResume() {
        answers += listOf(AccountStatusResult.Failure, AccountStatusResult.Ok(false))
        show()
        rule.onNodeWithText("HOME").assertExists()
        backToForeground()
        rule.onNodeWithText(blockText).assertExists()
        assertEquals(2, asked.size)
    }

    @Test
    fun aRunningStreamIsNeverSwitchedAway() {
        streaming = true
        answers += AccountStatusResult.Ok(false)
        show()
        rule.onNodeWithText("HOME").assertExists()
        streaming = false
        rule.waitForIdle()
        rule.onNodeWithText(blockText).assertExists()
    }

    @Test
    fun anotherUserIsCheckedAgain() {
        answers += listOf(AccountStatusResult.Ok(true), AccountStatusResult.Ok(false))
        show()
        rule.onNodeWithText("HOME").assertExists()
        userId = "user-2"
        rule.waitForIdle()
        rule.onNodeWithText(blockText).assertExists()
        assertEquals(listOf<String?>("user-1", "user-2"), asked)
    }

    @Test
    fun signedOutAsksNothing() {
        userId = null
        show()
        rule.onNodeWithText("HOME").assertExists()
        assertEquals(emptyList<String?>(), asked)
    }
}
