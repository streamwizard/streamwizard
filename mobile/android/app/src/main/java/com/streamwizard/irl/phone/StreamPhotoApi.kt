package com.streamwizard.irl.phone

import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** `/api/stream-photos/{id}`: a workflow's photo, piece by piece, or why there is none. */
class StreamPhotoApi(private val client: HttpClient, restApiUrl: String, private val log: (String) -> Unit = { Log.i("SwirlPhoto", it) }, private val hasAccessToken: suspend () -> Boolean = { true }) {
    private val url = "${restApiUrl.trimEnd('/')}/api/stream-photos"

    /** One piece, from byte [from] of [size]: [PhotoOutbox] sends the photo with it. */
    suspend fun piece(id: String, from: Int, size: Int, piece: ByteArray): PieceAnswer = try {
        // Not asked without a token: a 401 counts towards the rest-api's IP block.
        if (!hasAccessToken()) {
            PieceAnswer.Later
        } else {
            val response = client.put("$url/${id.encodeURLPathPart()}") {
                timeout { requestTimeoutMillis = PIECE_TIMEOUT_MS }
                parameter("from", from)
                parameter("size", size)
                contentType(ContentType.Application.OctetStream)
                setBody(piece)
            }
            answerOf(response.status.value, response.bodyAsText()).also { if (it !is PieceAnswer.Have) log("photo: $it (${response.status.value})") }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log("photo waits: ${e.javaClass.simpleName}")
        PieceAnswer.Later
    }

    private fun answerOf(status: Int, body: String): PieceAnswer = when (status) {
        200 -> {
            val answer = Json.parseToJsonElement(body).jsonObject
            if (answer["done"]?.jsonPrimitive?.booleanOrNull == true) PieceAnswer.Done else PieceAnswer.Have(answer.getValue("have").jsonPrimitive.int)
        }
        401, 408, 429, in 500..599 -> PieceAnswer.Later
        else -> PieceAnswer.Refused
    }

    /** Once only: without it the workflow goes on by itself after a minute. */
    suspend fun problem(id: String, problem: PhotoProblem) {
        try {
            if (!hasAccessToken()) return
            val response = client.post("$url/${id.encodeURLPathPart()}/problem") {
                timeout { requestTimeoutMillis = TIMEOUT_MS }
                contentType(ContentType.Application.Json)
                setBody(buildJsonObject { put("problem", problem.wire) }.toString())
            }
            log("no photo (${problem.wire}), told: ${response.status.value}")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log("no photo (${problem.wire}), not told: ${e.javaClass.simpleName}")
        }
    }

    private companion object {
        const val TIMEOUT_MS = 8_000L
        const val PIECE_TIMEOUT_MS = 20_000L
    }
}
