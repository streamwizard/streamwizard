package com.streamwizard.irl.net

import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.request.post
import io.ktor.client.statement.bodyAsText
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** One Cloud OBS scene; [uuid] stays the same across renames. */
data class ObsScene(val uuid: String, val name: String)

/** The scenes in OBS order and the one on program (null: unknown). */
data class ObsScenes(val currentUuid: String?, val scenes: List<ObsScene>)

/** Why a Cloud OBS command failed (the rest-api's status, or OBS's answer on the socket). */
enum class ObsCommandError { NOT_SIGNED_IN, NO_INSTANCE, NOT_RUNNING, UNKNOWN_SCENE, RATE_LIMITED, UNREACHABLE, OBS_REFUSED, FAILED }

sealed interface ObsCommandResult<out T> {
    data class Ok<T>(val value: T) : ObsCommandResult<T>
    data class Failed(val error: ObsCommandError) : ObsCommandResult<Nothing>
}

/** The socket URL with its single-use ticket: a credential, so it never prints (logs, `"$result"`). */
data class ObsSessionUrl(val value: String) {
    override fun toString() = "ObsSessionUrl(redacted)"
}

@Serializable
private data class ObsSessionDto(val wsUrl: String? = null)

/**
 * A Cloud OBS socket session from the rest-api (`POST /api/live/cloud-obs/session`, SWIRL-431, §7.1):
 * the answer's `wsUrl` carries a single-use ticket that lives 30 s, so every (re)connect asks again.
 * The app holds no OBS password or node token, only the Supabase bearer of [client]. Like
 * [LiveSessionApi], nothing is sent without an access token. The URL is a credential: never logged.
 */
class CloudObsSessionApi(
    private val client: HttpClient,
    restApiUrl: String,
    private val hasAccessToken: suspend () -> Boolean = { true },
    private val log: (String) -> Unit = { runCatching { Log.w("CloudObsSession", it) } },
) {
    private val url = "${restApiUrl.trimEnd('/')}/api/live/cloud-obs/session"

    /** The socket URL for one connect. */
    suspend fun sessionUrl(): ObsCommandResult<ObsSessionUrl> = try {
        if (!hasAccessToken()) return ObsCommandResult.Failed(ObsCommandError.NOT_SIGNED_IN)
        val response = client.post(url)
        val status = response.status.value
        val wsUrl = if (status == 200) parseSession(response.bodyAsText()) else null
        if (wsUrl == null) log("cloud obs session: HTTP $status" + if (status == 200) " (malformed answer)" else "")
        wsUrl?.let { ObsCommandResult.Ok(ObsSessionUrl(it)) } ?: ObsCommandResult.Failed(errorFor(status))
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log("cloud obs session failed: ${e.javaClass.simpleName}")
        ObsCommandResult.Failed(ObsCommandError.FAILED)
    }

    internal companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** A non-OK status (a 200 here had a malformed body). */
        fun errorFor(status: Int): ObsCommandError = when (status) {
            401 -> ObsCommandError.NOT_SIGNED_IN
            404 -> ObsCommandError.NO_INSTANCE
            409 -> ObsCommandError.NOT_RUNNING
            429 -> ObsCommandError.RATE_LIMITED
            502 -> ObsCommandError.UNREACHABLE
            else -> ObsCommandError.FAILED
        }

        /** A 200 body's `wsUrl`, or null when malformed. */
        fun parseSession(body: String): String? =
            runCatching { json.decodeFromString(ObsSessionDto.serializer(), body).wsUrl?.takeIf { it.isNotBlank() } }.getOrNull()
    }
}
