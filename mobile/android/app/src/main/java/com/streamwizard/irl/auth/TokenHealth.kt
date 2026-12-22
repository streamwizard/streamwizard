package com.streamwizard.irl.auth

import io.github.jan.supabase.auth.status.RefreshFailureCause
import io.github.jan.supabase.auth.status.SessionStatus
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.time.toJavaInstant

/** Why a refresh attempt failed (never the exception message). */
enum class RefreshFailureKind(val label: String) {
    /** No response: offline, DNS, timeout, connection reset. */
    NETWORK("network"),

    /** 5xx (and 408/429): the auth server is having trouble; retried. */
    SERVER("server"),

    /** Another 4xx from our own refresh call: the refresh token was not accepted. */
    REJECTED("rejected"),
}

/**
 * How fresh the account's access token is (SWIRL-94), for the Stream test screen, the streaming
 * notification and the logs. Times are wall-clock. Never holds a token.
 */
sealed interface TokenHealth {
    /** The session is still being loaded from storage. */
    data object Initializing : TokenHealth

    /** A session exists and its last refresh (if any) worked. */
    data class Ok(val expiresAt: Instant) : TokenHealth

    /** A refresh attempt failed, but the token is still valid until [expiresAt]; refresh is retried. */
    data class Retrying(val since: Instant, val cause: RefreshFailureKind, val expiresAt: Instant) : TokenHealth

    /** The token is past its expiry and refresh still fails; supabase-kt keeps retrying. */
    data class Expired(val since: Instant, val cause: RefreshFailureKind, val expiresAt: Instant?) : TokenHealth

    /** No session (never signed in, signed out, or supabase-kt dropped a rejected session). */
    data object SignedOut : TokenHealth
}

/** Inputs of [reduceTokenHealth], from `auth.sessionStatus`, `auth.events` and our own refresh calls. */
sealed interface TokenEvent {
    data object Loading : TokenEvent

    /** `SessionStatus.Authenticated`: a session with this expiry (loaded, signed in or refreshed). */
    data class SessionActive(val expiresAt: Instant) : TokenEvent

    /** One refresh attempt failed at [at] (`AuthEvent.RefreshFailure`, or our on-401 / watchdog call). */
    data class RefreshFailed(val at: Instant, val cause: RefreshFailureKind) : TokenEvent

    /** `SessionStatus.RefreshFailure`: supabase-kt sets it only once the session has expired. */
    data class ExpiredAndFailing(val at: Instant, val cause: RefreshFailureKind) : TokenEvent

    data object NoSession : TokenEvent
}

/**
 * Folds [event] into the token health.
 *
 * - A failure before expiry is [TokenHealth.Retrying], at or after expiry [TokenHealth.Expired];
 *   [TokenHealth.Retrying.since] / [TokenHealth.Expired.since] stay at the first failure.
 * - A session with a later expiry clears Retrying / Expired. One with the same (or an earlier)
 *   expiry does not: that is the old session re-emitted (e.g. a user update), not a refresh.
 * - Failures without a known session (loading, signed out) are ignored.
 */
fun reduceTokenHealth(previous: TokenHealth, event: TokenEvent): TokenHealth = when (event) {
    TokenEvent.Loading -> previous
    TokenEvent.NoSession -> TokenHealth.SignedOut
    is TokenEvent.SessionActive -> when (previous) {
        is TokenHealth.Retrying -> if (event.expiresAt.isAfter(previous.expiresAt)) TokenHealth.Ok(event.expiresAt) else previous
        is TokenHealth.Expired ->
            if (previous.expiresAt == null || event.expiresAt.isAfter(previous.expiresAt)) TokenHealth.Ok(event.expiresAt) else previous
        else -> TokenHealth.Ok(event.expiresAt)
    }
    is TokenEvent.RefreshFailed -> when (previous) {
        TokenHealth.Initializing, TokenHealth.SignedOut -> previous
        is TokenHealth.Ok ->
            if (event.at.isBefore(previous.expiresAt)) {
                TokenHealth.Retrying(event.at, event.cause, previous.expiresAt)
            } else {
                TokenHealth.Expired(event.at, event.cause, previous.expiresAt)
            }
        is TokenHealth.Retrying ->
            if (event.at.isBefore(previous.expiresAt)) {
                previous.copy(cause = event.cause)
            } else {
                TokenHealth.Expired(previous.since, event.cause, previous.expiresAt)
            }
        is TokenHealth.Expired -> previous.copy(cause = event.cause)
    }
    is TokenEvent.ExpiredAndFailing -> when (previous) {
        is TokenHealth.Retrying -> TokenHealth.Expired(previous.since, event.cause, previous.expiresAt)
        is TokenHealth.Expired -> previous.copy(cause = event.cause)
        is TokenHealth.Ok -> TokenHealth.Expired(event.at, event.cause, previous.expiresAt)
        TokenHealth.Initializing, TokenHealth.SignedOut -> TokenHealth.Expired(event.at, event.cause, null)
    }
}

/** The [TokenEvent] for a supabase-kt session status seen at [now]. Reads only the expiry. */
fun tokenEventFor(status: SessionStatus, now: Instant): TokenEvent = when (status) {
    SessionStatus.Initializing -> TokenEvent.Loading
    is SessionStatus.Authenticated -> TokenEvent.SessionActive(status.session.expiresAt.toJavaInstant())
    is SessionStatus.NotAuthenticated -> TokenEvent.NoSession
    is SessionStatus.RefreshFailure -> TokenEvent.ExpiredAndFailing(now, status.cause.kind())
}

/** supabase-kt's auto-refresh failure cause as a [RefreshFailureKind]. */
fun RefreshFailureCause.kind(): RefreshFailureKind = when (this) {
    is RefreshFailureCause.InternalServerError -> RefreshFailureKind.SERVER
    else -> RefreshFailureKind.NETWORK
}

/** A log line and whether it is a warning. */
data class AuthLogLine(val warn: Boolean, val text: String)

/**
 * The line to log when the token health changes from [old] to [new], or null: the first change
 * into Retrying, Expired or SignedOut, and the recovery to Ok. Times only, never a token.
 */
fun tokenHealthChangeLog(old: TokenHealth, new: TokenHealth, zone: ZoneId): AuthLogLine? = when {
    new is TokenHealth.Retrying && old !is TokenHealth.Retrying -> AuthLogLine(
        warn = true,
        "Token health: refresh failing since ${clockTime(new.since, zone)} (${new.cause.label}), " +
            "token valid until ${clockTime(new.expiresAt, zone)}; retrying",
    )
    new is TokenHealth.Expired && old !is TokenHealth.Expired -> AuthLogLine(
        warn = true,
        "Token health: token expired${new.expiresAt?.let { " at ${clockTime(it, zone)}" } ?: ""}, " +
            "refresh failing since ${clockTime(new.since, zone)} (${new.cause.label}); retrying",
    )
    new is TokenHealth.SignedOut && old !is TokenHealth.SignedOut ->
        AuthLogLine(warn = old !is TokenHealth.Initializing, "Token health: signed out (no session)")
    new is TokenHealth.Ok && (old is TokenHealth.Retrying || old is TokenHealth.Expired) ->
        AuthLogLine(warn = false, "Token health: OK again, valid until ${clockTime(new.expiresAt, zone)}")
    else -> null
}

/** Where supabase-kt schedules the next auto refresh: at 80 % of the token lifetime. */
const val AUTO_REFRESH_THRESHOLD = 0.8

/**
 * "Session refreshed (watchdog), valid for 3600 s, next refresh ~14:48:00". Only the lifetime
 * and times; the next auto refresh is estimated from [now] like supabase-kt does.
 */
fun refreshSuccessLog(reason: RefreshReason, expiresInS: Long, now: Instant, zone: ZoneId): String {
    val next = now.plusMillis((expiresInS * 1_000 * AUTO_REFRESH_THRESHOLD).toLong())
    return "Session refreshed (${reason.label}), valid for $expiresInS s, next refresh ~${clockTime(next, zone)}"
}

/**
 * "Session refresh failed (auto, network: UnknownHostException)" or "... (watchdog, server 503:
 * UnknownRestException)". [causeClass] is a class name; never pass an exception message.
 */
fun refreshFailureLog(reason: RefreshReason, error: RefreshError, causeClass: String): String =
    "Session refresh failed (${reason.label}, ${error.kind.label}${error.status?.let { " $it" } ?: ""}: $causeClass)"

/** Whether the watchdog must refresh now: the token expires within [margin] of [now] (wall clock). */
fun tokenNeedsRefresh(expiresAt: Instant?, now: Instant, margin: Duration): Boolean =
    expiresAt != null && expiresAt.isBefore(now.plus(margin))

private val CLOCK_TIME = DateTimeFormatter.ofPattern("HH:mm:ss")

/** Local time of day, "14:05:09". */
fun clockTime(instant: Instant, zone: ZoneId): String = CLOCK_TIME.format(instant.atZone(zone))
