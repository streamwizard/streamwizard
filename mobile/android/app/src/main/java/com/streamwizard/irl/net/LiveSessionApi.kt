package com.streamwizard.irl.net

import android.util.Log
import com.streamwizard.irl.crash.LiveSecrets
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import java.time.Instant
import java.util.Base64
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
private data class CreateSessionRequest(
    /** Null (the account's only key) stays out of the body (SWIRL-400). */
    @SerialName("stream_key_id") val streamKeyId: String? = null,
    /** Null (Auto) stays out of the body: defaults are not encoded. */
    val region: String? = null,
    /** The wanted stream delay (SWIRL-374); the answer's `latency_ms` may be lower (server max). */
    @SerialName("latency_ms") val latencyMs: Int? = null,
    /** Auto-grow delay on (SWIRL-392): the most the delay may grow to. Null (off) stays out of the body. */
    @SerialName("latency_max_ms") val latencyMaxMs: Int? = null,
    /** Which stream asks (SW-882). */
    @SerialName("stream_id") val streamId: String? = null,
    /** True when the app asks by itself; false stays out of the body. */
    val recovering: Boolean = false,
)

@Serializable
private data class KeyDto(val id: String? = null, val label: String? = null)

@Serializable
private data class KeysDto(val keys: List<KeyDto>)

@Serializable
private data class CloudObsDto(val state: String? = null)

/** The account's Cloud OBS (`GET /api/live/cloud-obs`, SWIRL-414); NONE: the account has no instance. */
enum class CloudObsState { RUNNING, STARTING, OFF, NONE }

/** A Cloud OBS start (`POST /api/live/cloud-obs/start`, SWIRL-415). */
sealed interface CloudObsStartResult {
    /** Started, or already on: [state] is RUNNING or STARTING. */
    data class Accepted(val state: CloudObsState) : CloudObsStartResult
    /** 403 `plan_required`: the account's Cloud OBS plan is not active. */
    data object PlanRequired : CloudObsStartResult
    /** 409 `stream_key_not_granted`: no Twitch stream key is connected on the web. */
    data object StreamKeyNotGranted : CloudObsStartResult
    /** Anything else: no instance, rate limited, the manager failed, offline, not signed in. */
    data object Failed : CloudObsStartResult
}

@Serializable
private data class ErrorCodeDto(val code: String? = null)

@Serializable
private data class RegionDto(val id: String? = null, val label: String? = null, val ping: PingDto? = null)

@Serializable
private data class PingDto(val host: String? = null, val port: Int? = null)

@Serializable
private data class RegionsDto(val regions: List<RegionDto>, val default: String? = null)

@Serializable
private data class IngestDto(val host: String, val port: Int)

@Serializable
private data class SessionDto(
    @SerialName("session_id") val sessionId: String,
    @SerialName("session_secret") val sessionSecret: String,
    @SerialName("protocol_version") val protocolVersion: Int,
    val ingest: List<IngestDto>,
    @SerialName("expires_at") val expiresAt: String,
    /** Missing before SWIRL-133. */
    @SerialName("latency_ms") val latencyMs: Int? = null,
    /** Whole seconds until `expires_at`; missing before SWIRL-140. */
    @SerialName("expires_in") val expiresIn: Long? = null,
    /** The ingest region the server used (SWIRL-313); missing from an older rest-api. */
    val region: String? = null,
    /** The ingest key the server used (SWIRL-400), also an auto-picked one; missing from an older rest-api. */
    @SerialName("stream_key_id") val streamKeyId: String? = null,
    /** Present only when auto-grow was asked and granted (SWIRL-392). */
    @SerialName("latency_max_ms") val latencyMaxMs: Int? = null,
)

@Serializable
private data class UpdateRequiredDto(val message: String? = null)

@Serializable
private data class RenewDto(
    @SerialName("session_id") val sessionId: String,
    @SerialName("expires_at") val expiresAt: String,
    @SerialName("expires_in") val expiresIn: Long,
)

/** The stream session calls behind an interface, so `stream.StreamController` runs on the JVM with a fake. */
interface LiveSessionClient {
    /**
     * [streamKeyId]: an id from `GET /api/live/keys` (SWIRL-400), or null to let the server use the account's only key.
     * [region]: an id from `GET /api/live/regions`, or null for Auto (the server's default).
     * [latencyMs]: the wanted stream delay (SWIRL-374), null for the server's default.
     * [latencyMaxMs]: auto-grow delay on (SWIRL-392), the most the delay may grow to; null: off.
     * [streamId]: the stream that asks (SW-882, [LiveSession.streamId]).
     * [recovering]: the app asks by itself, not a person; needs [streamId]. It is then refused
     * ([LiveSessionResult.LiveElsewhere]) while another stream has the key's open session, which any
     * other create revokes.
     */
    suspend fun createSession(
        streamKeyId: String?,
        region: String? = null,
        latencyMs: Int? = null,
        latencyMaxMs: Int? = null,
        streamId: String? = null,
        recovering: Boolean = false,
    ): LiveSessionResult

    /** Ends [sessionId] (one request, or none without an access token). */
    suspend fun endSession(sessionId: String): EndSessionResult

    /** Renews [sessionId] in place (SWIRL-140; one request, or none without an access token). */
    suspend fun renewSession(sessionId: String): RenewSessionResult

    /** The ingest regions with their ping targets; a client without them fails, so Auto sends no region. */
    suspend fun listRegions(): RegionsResult = RegionsResult.Failure

    /** The account's active ingest keys (SWIRL-400): ids and labels only. */
    suspend fun keys(): KeysResult = KeysResult.Failure

    /** The account's Cloud OBS state (SWIRL-414); null when not signed in or the request failed. */
    suspend fun cloudObs(): CloudObsState? = null

    /** Starts the account's Cloud OBS (SWIRL-415). */
    suspend fun startCloudObs(): CloudObsStartResult = CloudObsStartResult.Failed
}

/**
 * Stream session endpoints of the rest-api (`POST /api/live/sessions`, `.../:id/end` and
 * `.../:id/renew`).
 * The session secret is never logged or put into an error; the app never has a stream key value.
 *
 * Without an access token no request is sent ([LiveSessionResult.NotSignedIn],
 * [EndSessionResult.AuthFailure], [RenewSessionResult.NotSignedIn]): a request without `Authorization` only earns a 401, and the
 * rest-api's brute-force guard blocks the IP (shared by many phones behind a carrier NAT) after
 * 10 of those in 15 minutes.
 */
class LiveSessionApi(
    private val client: HttpClient,
    restApiUrl: String,
    /** Whether an access token is available (the app: `AuthRepository.accessToken() != null`). */
    private val hasAccessToken: suspend () -> Boolean = { true },
    /** Why an end failed (status or exception type; never the token or secret). */
    private val log: (String) -> Unit = { runCatching { Log.w("LiveSessionApi", it) } },
) : LiveSessionClient {

    private val baseUrl = "${restApiUrl.trimEnd('/')}/api/live/sessions"
    private val regionsUrl = "${restApiUrl.trimEnd('/')}/api/live/regions"
    private val keysUrl = "${restApiUrl.trimEnd('/')}/api/live/keys"
    private val cloudObsUrl = "${restApiUrl.trimEnd('/')}/api/live/cloud-obs"

    override suspend fun createSession(
        streamKeyId: String?,
        region: String?,
        latencyMs: Int?,
        latencyMaxMs: Int?,
        streamId: String?,
        recovering: Boolean,
    ): LiveSessionResult = try {
        if (!hasAccessToken()) return LiveSessionResult.NotSignedIn
        val response = client.post(baseUrl) {
            contentType(ContentType.Application.Json)
            val body = CreateSessionRequest(streamKeyId, region, latencyMs, latencyMaxMs, streamId, recovering)
            setBody(json.encodeToString(CreateSessionRequest.serializer(), body))
        }
        when (response.status.value) {
            201, 200 -> parseSession(response.bodyAsText())?.let { LiveSessionResult.Success(it) }
                ?: LiveSessionResult.Failure
            401 -> LiveSessionResult.NotSignedIn
            403 -> LiveSessionResult.InvalidStreamKey
            // Only this code ends recovery; any other 409 is tried again.
            409 -> if (errorCode(response.bodyAsText()) == "live_elsewhere") LiveSessionResult.LiveElsewhere else LiveSessionResult.Failure
            422 -> keyProblem(response.bodyAsText())
            429 -> LiveSessionResult.RateLimited(response.retryAfterSeconds())
            503 -> LiveSessionResult.Unavailable
            426 -> LiveSessionResult.UpdateRequired(updateMessage(response.bodyAsText()))
            else -> LiveSessionResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        LiveSessionResult.Failure
    }

    /** The ingest regions the streamer can pick (`GET /api/live/regions`, SWIRL-313). */
    override suspend fun listRegions(): RegionsResult = try {
        if (!hasAccessToken()) return RegionsResult.NotSignedIn
        val response = client.get(regionsUrl)
        when (response.status.value) {
            200 -> parseRegions(response.bodyAsText()) ?: RegionsResult.Failure
            401 -> RegionsResult.NotSignedIn
            else -> RegionsResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        RegionsResult.Failure
    }

    /** The account's active ingest keys (`GET /api/live/keys`, SWIRL-400). */
    override suspend fun keys(): KeysResult = try {
        if (!hasAccessToken()) return KeysResult.NotSignedIn
        val response = client.get(keysUrl)
        when (response.status.value) {
            200 -> parseKeys(response.bodyAsText()) ?: KeysResult.Failure
            401 -> KeysResult.NotSignedIn
            else -> KeysResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        KeysResult.Failure
    }

    /** `GET /api/live/cloud-obs` (SWIRL-414). */
    override suspend fun cloudObs(): CloudObsState? = try {
        if (!hasAccessToken()) return null
        val response = client.get(cloudObsUrl)
        if (response.status.value == 200) parseCloudObs(response.bodyAsText()) else null
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    /** `POST /api/live/cloud-obs/start` (SWIRL-415): 202 starting, 200 already running or starting. */
    override suspend fun startCloudObs(): CloudObsStartResult = try {
        if (!hasAccessToken()) return CloudObsStartResult.Failed
        val response = client.post("$cloudObsUrl/start")
        val status = response.status.value
        val result = when (status) {
            200, 202 -> when (val state = parseCloudObs(response.bodyAsText())) {
                CloudObsState.RUNNING, CloudObsState.STARTING -> CloudObsStartResult.Accepted(state)
                else -> CloudObsStartResult.Failed
            }
            403 -> CloudObsStartResult.PlanRequired
            409 -> if (errorCode(response.bodyAsText()) == "stream_key_not_granted") CloudObsStartResult.StreamKeyNotGranted else CloudObsStartResult.Failed
            else -> CloudObsStartResult.Failed
        }
        if (result !is CloudObsStartResult.Accepted) log("start cloud obs: HTTP $status")
        result
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log("start cloud obs failed: ${e.javaClass.simpleName}")
        CloudObsStartResult.Failed
    }

    override suspend fun endSession(sessionId: String): EndSessionResult = try {
        when {
            // Not a valid wire id: never build a URL from it.
            !SESSION_ID.matches(sessionId) -> EndSessionResult.Failed(status = null)
            !hasAccessToken() -> EndSessionResult.AuthFailure(status = null)
            else -> {
                val response = client.post("$baseUrl/$sessionId/end")
                val result = endResultFor(response.status.value, response.retryAfterSeconds())
                if (result != EndSessionResult.Ended) log("end session $sessionId: HTTP ${response.status.value}")
                result
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log("end session $sessionId failed: ${e.javaClass.simpleName}")
        EndSessionResult.Retryable()
    }

    override suspend fun renewSession(sessionId: String): RenewSessionResult = try {
        when {
            // Not a valid wire id: never build a URL from it.
            !SESSION_ID.matches(sessionId) -> RenewSessionResult.Gone
            !hasAccessToken() -> RenewSessionResult.NotSignedIn(status = null)
            else -> {
                val response = client.post("$baseUrl/$sessionId/renew") {
                    contentType(ContentType.Application.Json)
                    setBody("{}")
                }
                val status = response.status.value
                val result = if (status == 200) {
                    parseRenewal(sessionId, response.bodyAsText()) ?: RenewSessionResult.Failed(status)
                } else {
                    renewResultFor(status, response.retryAfterSeconds())
                }
                if (result !is RenewSessionResult.Renewed) {
                    log("renew session $sessionId: HTTP $status" + if (status == 200) " (malformed answer)" else "")
                }
                result
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log("renew session $sessionId failed: ${e.javaClass.simpleName}")
        RenewSessionResult.Failed()
    }

    private fun HttpResponse.retryAfterSeconds(): Int? =
        headers[HttpHeaders.RetryAfter]?.trim()?.toIntOrNull()?.takeIf { it >= 0 }

    internal companion object {
        /** An end call's HTTP status as an [EndSessionResult] (a 401 is after BearerAuth's one retry). */
        fun endResultFor(status: Int, retryAfterSeconds: Int?): EndSessionResult = when {
            status in 200..299 || status == 404 -> EndSessionResult.Ended
            status == 401 -> EndSessionResult.AuthFailure(status)
            status == 429 -> EndSessionResult.Retryable(status, retryAfterSeconds)
            status == 408 || status >= 500 -> EndSessionResult.Retryable(status)
            else -> EndSessionResult.Failed(status)
        }

        /** A renew call's non-200 HTTP status as a [RenewSessionResult] (a 401 is after BearerAuth's one retry). */
        fun renewResultFor(status: Int, retryAfterSeconds: Int?): RenewSessionResult = when (status) {
            404 -> RenewSessionResult.Gone
            401 -> RenewSessionResult.NotSignedIn(status)
            429 -> RenewSessionResult.Failed(status, retryAfterSeconds)
            else -> RenewSessionResult.Failed(status)
        }

        /**
         * A renew 200 body for [sessionId], or null when it is not one: another session id, an
         * `expires_at` that is not RFC 3339, or a negative or missing `expires_in`.
         */
        fun parseRenewal(sessionId: String, body: String): RenewSessionResult.Renewed? {
            val dto = try {
                json.decodeFromString(RenewDto.serializer(), body)
            } catch (e: Exception) {
                return null
            }
            if (dto.sessionId != sessionId || dto.expiresIn < 0) return null
            val expires = runCatching { Instant.parse(dto.expiresAt) }.getOrNull() ?: return null
            return RenewSessionResult.Renewed(expires, dto.expiresIn)
        }

        /**
         * A regions 200 body, or null when malformed. One bad entry does not fail the list: no id
         * drops it, no label shows the id, a bad `ping` leaves the region unpinged.
         */
        fun parseRegions(body: String): RegionsResult.Success? = try {
            val dto = json.decodeFromString(RegionsDto.serializer(), body)
            val regions = dto.regions.mapNotNull { r ->
                r.id?.takeIf { it.isNotBlank() }?.let { id ->
                    val host = r.ping?.host?.takeIf { it.isNotBlank() }
                    val port = r.ping?.port?.takeIf { it in 1..65535 }
                    val ping = if (host != null && port != null) IngestEndpoint(host, port) else null
                    IngestRegion(id, r.label?.takeIf { it.isNotBlank() } ?: id, ping)
                }
            }
            RegionsResult.Success(regions, dto.default)
        } catch (e: Exception) {
            null
        }

        /** A keys 200 body, or null when malformed; an entry without an id is dropped, one without a label shows its id. */
        fun parseKeys(body: String): KeysResult.Success? = try {
            val keys = json.decodeFromString(KeysDto.serializer(), body).keys.mapNotNull { k ->
                k.id?.takeIf { it.isNotBlank() }?.let { IngestKey(it, k.label?.takeIf { l -> l.isNotBlank() } ?: it) }
            }
            KeysResult.Success(keys)
        } catch (e: Exception) {
            null
        }

        /** A cloud-obs 200 body; null when malformed or a state this app does not know. */
        fun parseCloudObs(body: String): CloudObsState? = runCatching {
            json.decodeFromString(CloudObsDto.serializer(), body).state?.let { CloudObsState.valueOf(it.uppercase()) }
        }.getOrNull()

        /** An error body's `code`; null when malformed. */
        fun errorCode(body: String): String? = runCatching { json.decodeFromString(ErrorCodeDto.serializer(), body).code }.getOrNull()

        /** A create 422 (SWIRL-400): `no_key` or `key_required`; another code is a plain failure. */
        fun keyProblem(body: String): LiveSessionResult = when (errorCode(body)) {
            "no_key" -> LiveSessionResult.NoKey
            "key_required" -> LiveSessionResult.KeyRequired
            else -> LiveSessionResult.Failure
        }

        /** Shown when a 426 has no usable `message`. */
        const val UPDATE_FALLBACK = "This version of the app is no longer supported. Please update the app to go live."
        private const val MAX_UPDATE_MESSAGE = 300

        /** A 426 body's `message` (SWIRL-149): the server's "please update", or [UPDATE_FALLBACK]. */
        fun updateMessage(body: String): String = try {
            json.decodeFromString(UpdateRequiredDto.serializer(), body).message?.trim()
                ?.takeIf { it.isNotEmpty() && it.length <= MAX_UPDATE_MESSAGE } ?: UPDATE_FALLBACK
        } catch (e: Exception) {
            UPDATE_FALLBACK
        }

        private val json = Json { ignoreUnknownKeys = true }
        private val SESSION_ID = Regex("^[0-9a-f]{16}$")
        private const val SECRET_BYTES = 32

        /**
         * Null when the body is not a well-formed session; the caller maps that to Failure. A
         * `latency_ms` outside 800..10000 is refused, not clamped: the ingest refuses that session too.
         * So is a `latency_max_ms` (SWIRL-392) below the budget or above 10000.
         * `expires_in` is optional (SWIRL-140); a negative one is refused as malformed.
         */
        fun parseSession(body: String): LiveSession? {
            val dto = try {
                json.decodeFromString(SessionDto.serializer(), body)
            } catch (e: Exception) {
                return null
            }
            if (!SESSION_ID.matches(dto.sessionId) || dto.sessionId == "0000000000000000") return null
            LiveSecrets.remember(dto.sessionId)
            val secret = try {
                Base64.getUrlDecoder().decode(dto.sessionSecret)
            } catch (e: IllegalArgumentException) {
                return null
            }
            if (secret.size != SECRET_BYTES || dto.sessionSecret.contains('=')) {
                secret.fill(0)
                return null
            }
            val ok = dto.ingest.isNotEmpty() &&
                dto.ingest.all { it.host.isNotBlank() && it.port in 1..65535 }
            val expires = runCatching { Instant.parse(dto.expiresAt) }.getOrNull()
            val latencyOk = dto.latencyMs == null || dto.latencyMs in LiveSession.LATENCY_RANGE_MS
            val maxOk = dto.latencyMaxMs == null ||
                dto.latencyMaxMs in (dto.latencyMs ?: LiveSession.FALLBACK_LATENCY_MS)..LiveSession.LATENCY_RANGE_MS.last
            val expiresInOk = dto.expiresIn == null || dto.expiresIn >= 0
            if (!ok || expires == null || !latencyOk || !maxOk || !expiresInOk) {
                secret.fill(0)
                return null
            }
            return LiveSession(
                sessionId = dto.sessionId,
                secret = secret,
                protocolVersion = dto.protocolVersion,
                ingest = dto.ingest.map { IngestEndpoint(it.host, it.port) },
                expiresAt = expires,
                latencyMs = dto.latencyMs,
                expiresInSeconds = dto.expiresIn,
                region = dto.region,
                latencyMaxMs = dto.latencyMaxMs,
            ).apply { keyId = dto.streamKeyId?.takeIf { it.isNotBlank() } }
        }
    }
}
