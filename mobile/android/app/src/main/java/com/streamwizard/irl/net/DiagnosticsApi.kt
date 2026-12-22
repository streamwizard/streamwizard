package com.streamwizard.irl.net

import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.forms.ChannelProvider
import io.ktor.client.request.forms.formData
import io.ktor.client.request.forms.submitFormWithBinaryData
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.util.cio.readChannel
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The answer to one diagnostics send (SWIRL-497, `docs/live/dev/diagnostics-upload-contract.md`). */
sealed interface DiagnosticsUploadResult {
    /** Stored; [ref] like `SWD-7K3M-Q9XA`. */
    data class Sent(val ref: String) : DiagnosticsUploadResult
    data object NotSignedIn : DiagnosticsUploadResult
    data object NoAccess : DiagnosticsUploadResult
    data object TooBig : DiagnosticsUploadResult
    /** 429: [retryAfterS] from `Retry-After`, when given. */
    data class TooMany(val retryAfterS: Long?) : DiagnosticsUploadResult
    /** 422: [file] looked like it held a secret; nothing was stored. */
    data class Secret(val file: String?) : DiagnosticsUploadResult
    /** 400 or another answer the app did not expect. */
    data class Rejected(val error: String?) : DiagnosticsUploadResult
    /** Offline, a timeout or 5xx: nothing stored. */
    data object Failure : DiagnosticsUploadResult
}

/**
 * `POST /api/live/diagnostics` (SWIRL-497): one multipart request per tap on Send, with the
 * access token like [AccountApi]. Never retried here; only the confirm screen's Send calls it.
 */
class DiagnosticsApi(
    private val client: HttpClient,
    restApiUrl: String,
    private val hasAccessToken: suspend () -> Boolean = { true },
) {
    private val url = "${restApiUrl.trimEnd('/')}/api/live/diagnostics"

    /** [files]: (file name, gzip file), in the order of the meta's `files`; streamed from disk, never held in memory. */
    suspend fun upload(metaJson: String, files: List<Pair<String, File>>): DiagnosticsUploadResult = try {
        if (!hasAccessToken()) return DiagnosticsUploadResult.NotSignedIn
        val response = client.submitFormWithBinaryData(
            url,
            formData {
                append("meta", metaJson, Headers.build { append(HttpHeaders.ContentType, ContentType.Application.Json.toString()) })
                for ((name, file) in files) {
                    append(
                        name,
                        ChannelProvider(file.length()) { file.readChannel() },
                        Headers.build {
                            append(HttpHeaders.ContentType, "application/gzip")
                            append(HttpHeaders.ContentDisposition, "filename=\"$name\"")
                        },
                    )
                }
            },
        ) {
            // The client's 15 s is for small calls; up to 25 MiB over mobile data takes longer.
            timeout { requestTimeoutMillis = UPLOAD_TIMEOUT_MS }
        }
        val body = runCatching { response.bodyAsText() }.getOrDefault("")
        when (response.status.value) {
            201, 200 -> field(body, "ref")?.let { DiagnosticsUploadResult.Sent(it) } ?: DiagnosticsUploadResult.Failure
            400 -> DiagnosticsUploadResult.Rejected(field(body, "error"))
            // A 401 stores nothing on the server, so BearerAuth's one retry after a token refresh is not a second bundle.
            401 -> DiagnosticsUploadResult.NotSignedIn
            403 -> DiagnosticsUploadResult.NoAccess
            413 -> DiagnosticsUploadResult.TooBig
            422 -> DiagnosticsUploadResult.Secret(field(body, "file"))
            429 -> DiagnosticsUploadResult.TooMany(response.headers[HttpHeaders.RetryAfter]?.trim()?.toLongOrNull())
            in 500..599 -> DiagnosticsUploadResult.Failure
            else -> DiagnosticsUploadResult.Rejected(null)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        DiagnosticsUploadResult.Failure
    }

    private fun field(body: String, name: String): String? =
        runCatching { Json.parseToJsonElement(body).jsonObject[name]?.jsonPrimitive?.content }.getOrNull()

    private companion object {
        const val UPLOAD_TIMEOUT_MS = 180_000L
    }
}
