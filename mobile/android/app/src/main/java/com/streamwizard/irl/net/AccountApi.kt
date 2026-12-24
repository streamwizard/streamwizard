package com.streamwizard.irl.net

import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** `GET /api/account` (SWIRL-429). */
sealed interface AccountStatusResult {
    /** [webSetup]: the account was set up on the website; false: the app must not be used yet. */
    data class Ok(val webSetup: Boolean) : AccountStatusResult
    data object NotSignedIn : AccountStatusResult
    /** Offline, 5xx or a malformed answer. */
    data object Failure : AccountStatusResult
}

/** `DELETE /api/account` (SWIRL-429). */
sealed interface DeleteAccountResult {
    data object Deleted : DeleteAccountResult
    data object NotSignedIn : DeleteAccountResult
    data object Failure : DeleteAccountResult
}

@Serializable
private data class AccountDto(@SerialName("web_setup") val webSetup: Boolean)

/**
 * The account endpoints of the rest-api. Like [LiveSessionApi], sends nothing without an access
 * token (a 401 counts towards the rest-api's IP block).
 */
class AccountApi(
    private val client: HttpClient,
    restApiUrl: String,
    private val hasAccessToken: suspend () -> Boolean = { true },
) {
    private val url = "${restApiUrl.trimEnd('/')}/api/account"

    suspend fun status(): AccountStatusResult = try {
        if (!hasAccessToken()) return AccountStatusResult.NotSignedIn
        val response = client.get(url)
        when (response.status.value) {
            200 -> runCatching { json.decodeFromString(AccountDto.serializer(), response.bodyAsText()) }
                .map { AccountStatusResult.Ok(it.webSetup) }
                .getOrDefault(AccountStatusResult.Failure)
            401 -> AccountStatusResult.NotSignedIn
            else -> AccountStatusResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        AccountStatusResult.Failure
    }

    suspend fun delete(): DeleteAccountResult = try {
        if (!hasAccessToken()) return DeleteAccountResult.NotSignedIn
        val response = client.delete(url) {
            // The server first removes what the account has elsewhere (Cloud OBS, files, Twitch), then answers.
            timeout {
                requestTimeoutMillis = DELETE_TIMEOUT_MS
                socketTimeoutMillis = DELETE_TIMEOUT_MS
            }
        }
        when (response.status.value) {
            204, 200 -> DeleteAccountResult.Deleted
            401 -> DeleteAccountResult.NotSignedIn
            else -> DeleteAccountResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        DeleteAccountResult.Failure
    }

    private companion object {
        /** A little longer than the rest-api may take (modules/accounts/routes.ts). */
        const val DELETE_TIMEOUT_MS = 95_000L
        val json = Json { ignoreUnknownKeys = true }
    }
}
