package com.streamwizard.irl.net

import com.streamwizard.irl.BuildConfig
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.serialization.Serializable

@Serializable
data class IngestEndpoint(val host: String, val port: Int) {
    /** For log lines: host and port in debug builds only, never in release logcat (SWIRL-501). */
    fun logText(): String = if (BuildConfig.DEBUG) "$host:$port" else "the ingest"

    override fun toString(): String = logText()
}

/**
 * A live stream session from the rest-api. The [secret] is key material for the bonded UDP
 * protocol: memory only, never persisted or logged. [toString] redacts it; call [wipe] when done.
 *
 * One session starts at most one sender: [takeSecret] hands the secret over once (the native
 * sender zero-fills it), after which the session cannot start another one. A second sender on
 * the same secret would restart the transmit counter and reuse nonces (§4.3).
 *
 * The session owns the latency budget (SWIRL-133): [latencyMs] is the response's `latency_ms`
 * (800..10000, checked by the parser), the value the ingest gets from its lookup too. The app uses
 * it as it is: the server may answer less than the create request asked for (SWIRL-374). Null when
 * the response has none (a rest-api older than SWIRL-133): [latencyBudgetMs] then falls back to
 * [FALLBACK_LATENCY_MS].
 *
 * Auto-grow delay (SWIRL-392): [latencyMaxMs] is the answer's `latency_max_ms`, present only when
 * asked and granted ([latencyBudgetMs]..10000, checked by the parser). The ingest may grow the
 * delay up to it during an outage, so the sender runs at it ([senderBudgetMs]); null: off.
 *
 * Renewal (SWIRL-140): [expiresInSeconds] is the create answer's `expires_in` (null from a
 * rest-api older than SWIRL-140), from which the stream times its renewal on the monotonic
 * clock. A renewal moves [expiresAt]; id, secret and everything else stay.
 */
class LiveSession(
    val sessionId: String,
    val secret: ByteArray,
    val protocolVersion: Int,
    val ingest: List<IngestEndpoint>,
    expiresAt: Instant,
    val latencyMs: Int? = null,
    val expiresInSeconds: Long? = null,
    /** The ingest region the server used (SWIRL-313); null: its default, or an older rest-api. */
    val region: String? = null,
    val latencyMaxMs: Int? = null,
) {
    /** The stream delay the create request asked for (SWIRL-374); null when it asked none. */
    @Volatile var askedLatencyMs: Int? = null

    /** The ingest key id the server used (SWIRL-400, its `stream_key_id`, else the sent id); a switch sends it again. */
    @Volatile var keyId: String? = null

    /** The saved key id this session was asked with (null: none), for [usableFor]. */
    @Volatile var askedKeyId: String? = null

    /** The auto-grow max the create request asked for (SWIRL-392); null: auto-grow was off. */
    @Volatile var askedLatencyMaxMs: Int? = null

    /**
     * The stream this session belongs to (SW-882): a random UUID made when a person goes live, the
     * same for every session recovery moves the stream to. Null: none was sent.
     */
    @Volatile var streamId: String? = null

    /**
     * Whether an unused session can still be streamed on with the saved [delayMs], [keyId] and
     * auto-grow [latencyMaxMs] (SWIRL-374, SWIRL-400, SWIRL-392: they may have changed since Get
     * session). Compared with what was asked, not the answer, so a capped answer does not recreate
     * forever. A stale one is wiped: the next create revokes it on the server.
     */
    fun usableFor(delayMs: Int, keyId: String?, latencyMaxMs: Int?): Boolean {
        if (!isSpent && (askedLatencyMs != delayMs || askedKeyId != keyId || askedLatencyMaxMs != latencyMaxMs)) wipe()
        return !isSpent
    }

    /** The expiry as the rest-api last stated it (create, then each renewal). */
    @Volatile var expiresAt: Instant = expiresAt

    /** The budget this session's sender uses. */
    val latencyBudgetMs: Int get() = latencyMs ?: FALLBACK_LATENCY_MS

    /** The sender's budget: the auto-grow max when granted (it must keep outage frames that long), else [latencyBudgetMs]. */
    val senderBudgetMs: Int get() = latencyMaxMs ?: latencyBudgetMs

    /** The response had no `latency_ms`: [latencyBudgetMs] is the fallback, which the ingest may not use. */
    val latencyIsFallback: Boolean get() = latencyMs == null

    private val spent = AtomicBoolean(false)

    /** The secret was handed to a sender or wiped: no sender can start from this session. */
    val isSpent: Boolean get() = spent.get()

    /**
     * The secret for the one sender of this session (`NativeSender.nativeCreate` zero-fills it).
     * Throws IllegalStateException when it was taken or wiped before.
     */
    fun takeSecret(): ByteArray {
        check(spent.compareAndSet(false, true)) { "session $sessionId already started a sender or was wiped" }
        return secret
    }

    /** Zeroes the secret in place; safe to call again and after [takeSecret]. */
    fun wipe() {
        spent.set(true)
        secret.fill(0)
    }

    override fun toString(): String =
        "LiveSession(sessionId=$sessionId, secret=<redacted ${secret.size} bytes>, " +
            "protocolVersion=$protocolVersion, ingest=$ingest, expiresAt=$expiresAt, latencyMs=$latencyMs, " +
            "expiresInSeconds=$expiresInSeconds, region=$region, latencyMaxMs=$latencyMaxMs)"

    companion object {
        /**
         * Budget for a session response without `latency_ms` (a rest-api older than SWIRL-133):
         * the protocol's default. Not a setting: the session decides.
         */
        const val FALLBACK_LATENCY_MS = 2_000

        /** The protocol's allowed budget range; a session outside it is refused. */
        val LATENCY_RANGE_MS = 800..10_000
    }
}

sealed interface LiveSessionResult {
    data class Success(val session: LiveSession) : LiveSessionResult
    /** 403: the key id is unknown, not this account's or inactive, or the account has no plan. */
    data object InvalidStreamKey : LiveSessionResult

    /** 422 `no_key` (SWIRL-400): the account has no active ingest key. */
    data object NoKey : LiveSessionResult

    /** 422 `key_required` (SWIRL-400): the account has several keys and none was sent. */
    data object KeyRequired : LiveSessionResult

    /** 409 `live_elsewhere` (SW-882): a recovering stream asked while another phone is live with the key. */
    data object LiveElsewhere : LiveSessionResult
    data class RateLimited(val retryAfterSeconds: Int?) : LiveSessionResult
    data object NotSignedIn : LiveSessionResult
    data object Unavailable : LiveSessionResult
    data object Failure : LiveSessionResult

    /** 426: this app build is below the server's minimum (SWIRL-149); [message] is the server's "please update". */
    data class UpdateRequired(val message: String) : LiveSessionResult
}

/** One ingest region from `GET /api/live/regions` (SWIRL-313); [ping] is the node Auto pings (SWIRL-314). */
@Serializable
data class IngestRegion(val id: String, val label: String, val ping: IngestEndpoint? = null)

/** One active ingest key of the account (`GET /api/live/keys`, SWIRL-400); never the key value. */
data class IngestKey(val id: String, val label: String)

/** Outcome of one `GET /api/live/keys` (SWIRL-400). */
sealed interface KeysResult {
    data class Success(val keys: List<IngestKey>) : KeysResult
    data object NotSignedIn : KeysResult
    data object Failure : KeysResult
}

/** Outcome of one `GET /api/live/regions` (SWIRL-313). */
sealed interface RegionsResult {
    /** [default]: the region Auto uses, or null when the server has none. */
    data class Success(val regions: List<IngestRegion>, val default: String?) : RegionsResult
    data object NotSignedIn : RegionsResult
    data object Failure : RegionsResult
}

/** Outcome of one `POST /api/live/sessions/:id/renew` (SWIRL-140; never carries a token or secret). */
sealed interface RenewSessionResult {
    /** Renewed: the session now expires at [expiresAt], [expiresInS] seconds after the answer. */
    data class Renewed(val expiresAt: Instant, val expiresInS: Long) : RenewSessionResult

    /**
     * 404: no such session for this user, or it ended, was revoked, expired, or its key or plan
     * went. Also a malformed id (no request): neither gets better by retrying.
     */
    data object Gone : RenewSessionResult

    /**
     * Not signed in: no access token (nothing was sent, [status] null), or still 401 after
     * BearerAuth's one refresh-and-retry. Must not be repeated without a new token.
     */
    data class NotSignedIn(val status: Int?) : RenewSessionResult

    /** Network error, 5xx, 429 (with its Retry-After), another 4xx or a malformed answer: retried. */
    data class Failed(val status: Int? = null, val retryAfterSeconds: Int? = null) : RenewSessionResult
}

/** Outcome of one `POST /api/live/sessions/:id/end` (never carries a token or secret). */
sealed interface EndSessionResult {
    /** Ended (204), or already gone (404). */
    data object Ended : EndSessionResult

    /**
     * Not signed in: no access token (nothing was sent), or still 401 after BearerAuth's one
     * refresh-and-retry ([status] 401). Must not be repeated without a new token: the rest-api
     * blocks an IP after repeated 401s.
     */
    data class AuthFailure(val status: Int?) : EndSessionResult

    /** Network error, 5xx or 429 (with its Retry-After in seconds, if any): worth another try. */
    data class Retryable(val status: Int? = null, val retryAfterSeconds: Int? = null) : EndSessionResult

    /** Will not get better by retrying: a malformed id or another 4xx. */
    data class Failed(val status: Int?) : EndSessionResult
}
