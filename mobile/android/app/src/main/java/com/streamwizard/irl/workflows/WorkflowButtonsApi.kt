package com.streamwizard.irl.workflows

import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A switched-on workflow that starts with "I press a button". [icon] and [color] are names from the website's list. */
@Serializable
data class WorkflowButton(val id: String, val name: String, val icon: String = "", val color: String = "")

/** `GET /api/workflow-buttons`. */
sealed interface WorkflowButtonsResult {
    data class Ok(val buttons: List<WorkflowButton>) : WorkflowButtonsResult
    data object NotSignedIn : WorkflowButtonsResult
    /** A server without the route: the drawer works as before it. */
    data object Unsupported : WorkflowButtonsResult
    /** Offline, 5xx or a malformed answer. */
    data object Failure : WorkflowButtonsResult
}

/** `POST /api/workflow-buttons/{id}/press`. */
enum class PressResult {
    /** The workflow engine has it. */
    SENT,
    NOT_SIGNED_IN,
    /** The workflow was switched off or deleted since the list was read. */
    GONE,
    RATE_LIMITED,
    /** No answer: it may have arrived. */
    NO_ANSWER,
    FAILED,
}

interface WorkflowButtonsBackend {
    suspend fun list(): WorkflowButtonsResult
    /** The same [pressId] sent again starts nothing twice. */
    suspend fun press(id: String, pressId: String): PressResult
}

/** Like [com.streamwizard.irl.net.AccountApi], sends nothing without an access token. */
class WorkflowButtonsApi(
    private val client: HttpClient,
    restApiUrl: String,
    private val hasAccessToken: suspend () -> Boolean = { true },
) : WorkflowButtonsBackend {
    private val url = "${restApiUrl.trimEnd('/')}/api/workflow-buttons"

    override suspend fun list(): WorkflowButtonsResult = try {
        if (!hasAccessToken()) return WorkflowButtonsResult.NotSignedIn
        val response = client.get(url)
        when (response.status.value) {
            200 -> WorkflowButtonsResult.Ok(json.decodeFromString(ListDto.serializer(), response.bodyAsText()).buttons)
            401 -> WorkflowButtonsResult.NotSignedIn
            404 -> WorkflowButtonsResult.Unsupported
            else -> WorkflowButtonsResult.Failure
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        WorkflowButtonsResult.Failure
    }

    override suspend fun press(id: String, pressId: String): PressResult = try {
        if (!hasAccessToken()) return PressResult.NOT_SIGNED_IN
        val response = client.post("$url/${id.encodeURLPathPart()}/press") {
            timeout { requestTimeoutMillis = PRESS_TIMEOUT_MS }
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("press_id", pressId) }.toString())
        }
        when (response.status.value) {
            202, 200 -> PressResult.SENT
            401 -> PressResult.NOT_SIGNED_IN
            404 -> PressResult.GONE
            429 -> PressResult.RATE_LIMITED
            else -> PressResult.FAILED
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        PressResult.NO_ANSWER
    }

    @Serializable
    private data class ListDto(val buttons: List<WorkflowButton>)

    private companion object {
        /** Short: the streamer waits for it with a finger over the button. */
        const val PRESS_TIMEOUT_MS = 8_000L
        val json = Json { ignoreUnknownKeys = true }
    }
}
