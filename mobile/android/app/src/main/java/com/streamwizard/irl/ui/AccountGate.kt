package com.streamwizard.irl.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.streamwizard.irl.AppContainer
import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.auth.SIGNED_OUT_NOTICE
import com.streamwizard.irl.net.AccountStatusResult
import com.streamwizard.irl.net.DeleteAccountResult
import com.streamwizard.irl.ui.screens.LoadingScreen
import com.streamwizard.irl.ui.screens.WebSetupScreen
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Whether a status answer means the account still needs the website (SWIRL-429). Fails open:
 * offline, 5xx and not signed in let the app through, so an offline start keeps working.
 */
internal fun needsWebSetup(result: AccountStatusResult): Boolean = result == AccountStatusResult.Ok(webSetup = false)

/** Whether the web-setup screen replaces the app: never while a stream runs (same rule as [redirectFor]). */
internal fun showWebSetup(needsWebSetup: Boolean, streamRunning: Boolean): Boolean = needsWebSetup && !streamRunning

/**
 * Settings > Delete account: true when handled (deleted, or the session was already gone; both
 * sign out with a notice for the login screen), false when the caller should say "try again".
 * NonCancellable: leaving the Settings tab must not cut the delete off from its sign-out.
 */
internal suspend fun deleteAccountAndSignOut(
    delete: suspend () -> DeleteAccountResult,
    signOut: suspend (notice: String) -> Unit,
): Boolean = withContext(NonCancellable) {
    val notice = when (delete()) {
        DeleteAccountResult.Deleted -> ACCOUNT_DELETED_NOTICE
        // 401 after the refresh retry: the account is already gone or the session is dead.
        DeleteAccountResult.NotSignedIn -> SIGNED_OUT_NOTICE
        DeleteAccountResult.Failure -> return@withContext false
    }
    signOut(notice)
    true
}

/** How long the first check may hold the app on the loading screen before it fails open. */
internal const val FIRST_CHECK_WAIT_MS = 3_000L

internal const val ACCOUNT_DELETED_NOTICE = "Your account and all its data were deleted."

/** [WebSetupGate] wired to the app's account API, stream and sign-out. */
@Composable
internal fun AccountGate(container: AppContainer, authState: AuthState, content: @Composable () -> Unit) {
    val controller = container.streamController
    val streamState = controller.state.collectAsState()
    val running by remember(streamState) { derivedStateOf { streamRunning(streamState.value) } }
    val scope = rememberCoroutineScope()
    WebSetupGate(
        userId = (authState as? AuthState.SignedIn)?.user?.id,
        streamRunning = running,
        status = container.accountApi::status,
        onSignOut = { scope.launch { container.authRepository.signOut() } },
        onDeleteAccount = { deleteAccountAndSignOut(container.accountApi::delete, container.authRepository::signOut) },
        content = content,
    )
}

/**
 * Accounts are made on the website only (SWIRL-429): after sign-in, `GET /api/account` per user;
 * `web_setup: false` shows [WebSetupScreen] instead of [content]. The first check holds the app on
 * the loading screen for up to [FIRST_CHECK_WAIT_MS], so a new account does not flash Home; after
 * that, and after a failed answer, [content] shows. A failed check is asked again on the next
 * resume (foreground or app start). Plain `remember`: a process restart checks again.
 */
@Composable
internal fun WebSetupGate(
    userId: String?,
    streamRunning: Boolean,
    status: suspend () -> AccountStatusResult,
    onSignOut: () -> Unit,
    onDeleteAccount: suspend () -> Boolean,
    content: @Composable () -> Unit,
) {
    var checked by remember(userId) { mutableStateOf(false) }
    var needsSetup by remember(userId) { mutableStateOf(false) }
    var checking by remember(userId) { mutableStateOf(false) }
    var answered by remember(userId) { mutableStateOf(false) }
    var waitOver by remember(userId) { mutableStateOf(false) }
    LaunchedEffect(userId) {
        delay(FIRST_CHECK_WAIT_MS)
        waitOver = true
    }
    val scope = rememberCoroutineScope()
    val check: () -> Unit = {
        if (userId != null && !checking) {
            checking = true
            scope.launch {
                try {
                    val result = status()
                    needsSetup = needsWebSetup(result)
                    checked = result is AccountStatusResult.Ok
                } finally {
                    checking = false
                    answered = true
                }
            }
        }
    }
    LifecycleResumeEffect(userId) {
        if (!checked) check()
        onPauseOrDispose {}
    }

    if (userId != null && !answered && !waitOver && !streamRunning) {
        LoadingScreen(onRetry = { false })
    } else if (userId != null && showWebSetup(needsSetup, streamRunning)) {
        WebSetupScreen(checking = checking, onCheckAgain = check, onSignOut = onSignOut, onDeleteAccount = onDeleteAccount)
    } else {
        content()
    }
}
