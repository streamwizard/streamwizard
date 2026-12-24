package com.streamwizard.irl.auth

import android.content.Intent
import android.util.Log
import com.streamwizard.irl.net.AccessTokenProvider
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.annotations.SupabaseExperimental
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.event.AuthEvent
import io.github.jan.supabase.auth.exception.NoSessionFoundException
import io.github.jan.supabase.auth.OtpType
import io.github.jan.supabase.auth.providers.Twitch
import io.github.jan.supabase.auth.status.RefreshFailureCause
import io.github.jan.supabase.auth.status.SessionSource
import io.github.jan.supabase.auth.status.SessionStatus
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Duration.Companion.seconds
import kotlin.time.toJavaInstant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * StreamWizard account session (Supabase Auth, Twitch OAuth with PKCE).
 *
 * Logging rule: never log tokens, sessions, auth codes or exception messages from auth calls;
 * only exception class names. Never log a `UserSession`, `SessionStatus`, `SessionSource` or
 * `RefreshFailureCause` object: their `toString` contains tokens or exception messages.
 *
 * Token freshness (SWIRL-94): [tokenHealth] follows `auth.sessionStatus`, supabase-kt's
 * `AuthEvent.RefreshFailure` and our own refresh calls ([refreshAccessToken] after a 401,
 * [checkTokenFreshness] from the [TokenWatchdog]). Every successful refresh logs one line with
 * its lifetime, every failed attempt one warning with the cause class.
 */
class AuthRepository(
    private val supabase: SupabaseClient,
    private val scope: CoroutineScope,
    private val signInLink: SignInLink,
    private val clock: Clock = Clock.systemUTC(),
    private val zone: ZoneId = ZoneId.systemDefault(),
    private val isOnline: () -> Boolean = { true },
) : AccessTokenProvider {

    private val auth: Auth get() = supabase.auth

    val authState: StateFlow<AuthState> = auth.sessionStatus
        .runningFold(AuthState.Initializing as AuthState, ::reduceAuthState)
        .stateIn(scope, SharingStarted.Eagerly, AuthState.Initializing)

    private val _signInStatus = MutableStateFlow<SignInStatus>(SignInStatus.Idle)
    val signInStatus: StateFlow<SignInStatus> = _signInStatus.asStateFlow()

    val currentUser: AccountUser? get() = (authState.value as? AuthState.SignedIn)?.user

    private val _tokenHealth = MutableStateFlow<TokenHealth>(TokenHealth.Initializing)

    /** How fresh the access token is; see [TokenHealth]. */
    val tokenHealth: StateFlow<TokenHealth> = _tokenHealth.asStateFlow()

    private val healthLock = Any()

    /** Set by [signOut] and [retryLoadSession]'s clear, so the sign-out they cause shows no notice. */
    private val ownSignOut = AtomicBoolean(false)

    private val retrying = AtomicBoolean(false)

    /** Our refresh call in flight, so its new session is logged with that reason (else "auto"). */
    private val pendingRefresh = AtomicReference<RefreshReason?>(null)

    private val refresher = SessionRefresher(
        session = object : RefreshableSession {
            override fun accessToken(): String? = auth.currentAccessTokenOrNull()
            override fun expiresAt(): Instant? = auth.currentSessionOrNull()?.expiresAt?.toJavaInstant()
            override fun lifetime(): Duration? = auth.currentSessionOrNull()?.expiresIn?.let { Duration.ofSeconds(it) }
            override suspend fun refresh() = auth.refreshCurrentSession()
        },
        clock = clock,
        listener = object : SessionRefresher.Listener {
            override fun onRefreshStarting(reason: RefreshReason) = pendingRefresh.set(reason)

            override fun onRefreshFailed(reason: RefreshReason, error: RefreshError, cause: Throwable, at: Instant) {
                pendingRefresh.compareAndSet(reason, null)
                Log.w(TAG, refreshFailureLog(reason, error, cause.javaClass.simpleName))
                applyTokenEvent(TokenEvent.RefreshFailed(at, error.kind))
            }
        },
    )

    init {
        scope.launch { auth.sessionStatus.collect(::onSessionStatus) }
        scope.launch { collectAuthEvents() }
        scope.launch { watchAutomaticSignOut() }
    }

    // Raw statuses, not [authState]: only they carry isSignOut (a revoked session cleared at a cold start).
    private suspend fun watchAutomaticSignOut() {
        var previous: AuthState = AuthState.Initializing
        auth.sessionStatus.collect { status ->
            val next = reduceAuthState(previous, status)
            // Only on entering SignedIn: a refresh while signOut() waits on the server must keep the flag.
            if (next is AuthState.SignedIn && previous !is AuthState.SignedIn) ownSignOut.set(false)
            if (status is SessionStatus.NotAuthenticated &&
                isAutomaticSignOut(previous, status.isSignOut, ownSignOut.getAndSet(false))
            ) {
                Log.i(TAG, "Signed out without a user sign-out")
                _signInStatus.value = SignInStatus.Notice(SIGNED_OUT_NOTICE)
            }
            previous = next
        }
    }

    // `auth.events` is marked experimental in supabase-kt 3.8.0; it is the only place where a
    // failed auto-refresh attempt shows before the token has expired.
    @OptIn(SupabaseExperimental::class)
    private suspend fun collectAuthEvents() {
        auth.events.collect { event ->
            if (event is AuthEvent.RefreshFailure) onAutoRefreshFailure(event.cause)
        }
    }

    /** Opens the Twitch login page (Custom Tab). The result arrives via [handleDeeplink]. */
    suspend fun signInWithTwitch() {
        _signInStatus.value = SignInStatus.InProgress
        try {
            auth.signInWith(Twitch, redirectUrl = signInLink.redirectUrl)
            // Browser is open; the user may come back without finishing, so don't stay busy.
            _signInStatus.value = SignInStatus.Idle
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Could not start Twitch sign-in (${e.javaClass.simpleName})")
            _signInStatus.value = signInFailure(isOnline(), "Could not open the Twitch sign-in page.")
        }
    }

    /**
     * Debug builds only (the login screen shows it only when BuildConfig.DEBUG): redeems a
     * magic-link token hash (Auth admin generate_link), so a rig emulator signs in its local rig
     * user without Twitch (SWIRL-299).
     */
    suspend fun signInWithTokenHash(tokenHash: String) {
        _signInStatus.value = SignInStatus.InProgress
        try {
            auth.verifyEmailOtp(type = OtpType.Email.MAGIC_LINK, tokenHash = tokenHash.trim())
            _signInStatus.value = SignInStatus.Idle
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Token sign-in failed (${e.javaClass.simpleName})")
            _signInStatus.value = SignInStatus.Failed("Token sign-in failed.")
        }
    }

    /** Handles the link the browser opens after signing in ([SignInLink]). */
    fun handleDeeplink(intent: Intent) {
        val data = intent.data ?: return
        if (!signInLink.matches(data)) return
        val errorStatus = callbackErrorStatus(data.getQueryParameter("error"), data.getQueryParameter("error_description"))
        if (errorStatus != null) {
            _signInStatus.value = errorStatus
            return
        }
        val code = data.getQueryParameter("code") ?: return
        _signInStatus.value = SignInStatus.InProgress
        scope.launch { exchangeCode(code) }
    }

    /** The code only works together with the verifier this app stored when it opened the browser (PKCE). */
    private suspend fun exchangeCode(code: String) {
        _signInStatus.value = try {
            auth.exchangeCodeForSession(code)
            SignInStatus.Idle
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Code exchange failed (${e.javaClass.simpleName})")
            signInFailure(isOnline(), "Sign-in could not be completed. Please try again.")
        }
    }

    /**
     * Signs out on the server if reachable; always clears the local session. [notice]: shown on
     * the login screen afterwards (e.g. after the account was deleted, SWIRL-429).
     */
    suspend fun signOut(notice: String? = null) = withContext(NonCancellable) {
        // NonCancellable: the calling screen leaves composition as soon as the state flips.
        ownSignOut.set(true)
        try {
            auth.signOut()
        } catch (e: Exception) {
            Log.w(TAG, "Server sign-out failed, clearing local session (${e.javaClass.simpleName})")
            auth.clearSession()
        } finally {
            clearOwnSignOutUnlessSignedOut()
        }
        _signInStatus.value = signedOutStatus(notice)
    }

    /**
     * Loading screen "Retry". With no session stored and the status still Initializing, clears
     * the status so the app goes to the login screen. A stored session is never touched: the
     * start-up load is then most likely refreshing it, and a second load would send the same
     * refresh token again (GoTrue: refresh_token_already_used, the session is lost), while an
     * import without refresh could overwrite a session that refresh just saved.
     * Returns false when the app has to keep waiting.
     */
    suspend fun retryLoadSession(): Boolean {
        if (!retrying.compareAndSet(false, true)) return false
        try {
            if (auth.sessionStatus.value !is SessionStatus.Initializing) return true
            // Reads storage only (no refresh); a session manager throws this when none is stored.
            val stored = try {
                auth.sessionManager.loadSession()
                true
            } catch (e: NoSessionFoundException) {
                false
            }
            Log.i(TAG, "Loading retry: ${if (stored) "session stored, still waiting" else "no session stored"}")
            if (!retryClearsSession(stored, auth.sessionStatus.value is SessionStatus.Initializing)) return !stored
            ownSignOut.set(true)
            try {
                auth.clearSession()
            } finally {
                clearOwnSignOutUnlessSignedOut()
            }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Loading retry failed (${e.javaClass.simpleName})")
            return false
        } finally {
            retrying.set(false)
        }
    }

    /** A sign-out that did not happen must not swallow the notice for a later real one. */
    private fun clearOwnSignOutUnlessSignedOut() {
        if (auth.sessionStatus.value !is SessionStatus.NotAuthenticated) ownSignOut.set(false)
    }

    override suspend fun accessToken(): String? {
        if (auth.sessionStatus.value is SessionStatus.Initializing) {
            withTimeoutOrNull(INIT_WAIT) { auth.awaitInitialization() }
        }
        return auth.currentAccessTokenOrNull()
    }

    override suspend fun refreshAccessToken(rejectedToken: String): String? = refresher.refreshAfter401(rejectedToken)

    /**
     * Watchdog round ([TokenWatchdog]): refreshes when the token expires within 5 minutes (at
     * most 10 % of its lifetime) by the wall clock, through the same path as the on-401 refresh. Failures are logged and show in
     * [tokenHealth]; nothing is thrown for them.
     */
    suspend fun checkTokenFreshness(): WatchdogResult = refresher.refreshIfExpiringSoon()

    private fun onSessionStatus(status: SessionStatus) {
        val now = clock.instant()
        if (status is SessionStatus.Authenticated) {
            val source = status.source
            if (source is SessionSource.Refresh) {
                val reason = pendingRefresh.getAndSet(null) ?: RefreshReason.AUTO
                Log.i(TAG, refreshSuccessLog(reason, status.session.expiresIn, now, zone))
            } else {
                // Class name only: SessionSource.toString() can contain a session.
                val expiresAt = status.session.expiresAt.toJavaInstant()
                Log.i(TAG, "Session active (${source.javaClass.simpleName}), valid until ${clockTime(expiresAt, zone)}")
            }
        }
        applyTokenEvent(tokenEventFor(status, now))
    }

    /** supabase-kt's auto-refresh failed one attempt; it retries after its retry delay (10 s). */
    private fun onAutoRefreshFailure(cause: RefreshFailureCause) {
        val (status, exception) = when (cause) {
            is RefreshFailureCause.InternalServerError -> cause.exception.statusCode to cause.exception
            is RefreshFailureCause.NetworkError -> null to cause.exception
            else -> null to cause
        }
        // Class name only: the cause's and the exception's toString() carry the message.
        Log.w(TAG, refreshFailureLog(RefreshReason.AUTO, RefreshError(cause.kind(), status), exception.javaClass.simpleName) + "; retrying")
        applyTokenEvent(TokenEvent.RefreshFailed(clock.instant(), cause.kind()))
    }

    private fun applyTokenEvent(event: TokenEvent) = synchronized(healthLock) {
        val old = _tokenHealth.value
        val new = reduceTokenHealth(old, event)
        if (new == old) return@synchronized
        _tokenHealth.value = new
        tokenHealthChangeLog(old, new, zone)?.let { line -> if (line.warn) Log.w(TAG, line.text) else Log.i(TAG, line.text) }
    }

    companion object {
        private const val TAG = "AuthRepository"
        private val INIT_WAIT = 10.seconds
    }
}
