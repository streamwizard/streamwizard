package com.streamwizard.irl.switcher

import io.ktor.client.HttpClient
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The answer of a `/api/auto-switcher` call (SWIRL-491). */
sealed interface SwitcherResult {
    data class Ok(val settings: SwitcherSettings) : SwitcherResult
    data object NotSignedIn : SwitcherResult
    /** A server without the routes (404 on the read): the app works as before them. */
    data object Unsupported : SwitcherResult
    /** No setup on the website (a write). */
    data object NoSetup : SwitcherResult
    /** Turned off on the website (a write). */
    data object Off : SwitcherResult
    /** No active Cloud OBS plan (a change or a new hold; a read or a release needs none). */
    data object NoPlan : SwitcherResult
    /** "Own values" with none stored. */
    data object NoOwnValues : SwitcherResult
    /** The settings changed on the server while this save was made (a website save in between). */
    data object Changed : SwitcherResult
    data object RateLimited : SwitcherResult
    /** Offline, 5xx or a malformed answer. */
    data object Failure : SwitcherResult
}

/** What a tap changes. */
sealed interface SwitcherChange {
    data class Place(val id: String) : SwitcherChange
    data class FrozenTime(val seconds: Int) : SwitcherChange
}

/**
 * The user's own auto switcher on the rest-api: read, place, frozen time, hold and release.
 * Like [com.streamwizard.irl.net.AccountApi], sends nothing without an access token.
 */
class AutoSwitcherApi(
    private val client: HttpClient,
    restApiUrl: String,
    private val hasAccessToken: suspend () -> Boolean = { true },
) : SwitcherBackend {
    private val url = "${restApiUrl.trimEnd('/')}/api/auto-switcher"

    override suspend fun read(): SwitcherResult = call { client.get(url) }

    override suspend fun change(change: SwitcherChange): SwitcherResult = when (change) {
        is SwitcherChange.Place -> put("$url/place", buildJsonObject { put("place", change.id) }.toString())
        is SwitcherChange.FrozenTime -> put("$url/frozen-time", buildJsonObject { put("frozen_s", change.seconds) }.toString())
    }

    /** Holds [sceneUuid] until released, like a scene tap on the deck. */
    override suspend fun hold(sceneUuid: String, sceneName: String?): SwitcherResult = put(
        "$url/hold",
        buildJsonObject {
            put("scene_uuid", sceneUuid)
            put("scene_name", sceneName?.take(MAX_NAME)?.let(::JsonPrimitive) ?: JsonNull)
        }.toString(),
    )

    override suspend fun release(): SwitcherResult = call { client.delete("$url/hold") }

    private suspend fun put(to: String, body: String) = call {
        client.put(to) {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
    }

    private suspend fun call(request: suspend () -> HttpResponse): SwitcherResult = try {
        if (!hasAccessToken()) {
            SwitcherResult.NotSignedIn
        } else {
            val response = request()
            val body = response.bodyAsText()
            when (response.status.value) {
                200 -> parseSwitcherSettings(body)?.let { SwitcherResult.Ok(it) } ?: SwitcherResult.Failure
                401 -> SwitcherResult.NotSignedIn
                403 -> if ("\"no_plan\"" in body) SwitcherResult.NoPlan else SwitcherResult.Failure
                404 -> if ("no_setup" in body) SwitcherResult.NoSetup else SwitcherResult.Unsupported
                409 -> when {
                    "switcher_off" in body -> SwitcherResult.Off
                    "no_own_values" in body -> SwitcherResult.NoOwnValues
                    "\"changed\"" in body -> SwitcherResult.Changed
                    else -> SwitcherResult.Failure
                }
                429 -> SwitcherResult.RateLimited
                else -> SwitcherResult.Failure
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        SwitcherResult.Failure
    }

    private companion object {
        /** The rest-api takes scene names of up to 200 characters. */
        const val MAX_NAME = 200
    }
}
