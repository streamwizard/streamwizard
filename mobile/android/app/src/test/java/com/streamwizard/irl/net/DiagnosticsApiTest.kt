package com.streamwizard.irl.net

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-497: `POST /api/live/diagnostics`, one request per call, no retry. */
class DiagnosticsApiTest {

    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun api(hasToken: Boolean = true, handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) = DiagnosticsApi(
        createAuthenticatedHttpClient(
            engine = MockEngine { request ->
                requests += request
                bodies += request.body.toByteArray().decodeToString()
                handler(request)
            },
            tokenProvider = FakeTokens(),
            origins = listOf(ApiOrigin(restUrl)),
        ),
        restUrl,
        hasAccessToken = { hasToken },
    )

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode, headers: List<Pair<String, String>> = emptyList()) =
        respond(body, status, headersOf(*(headers + (HttpHeaders.ContentType to "application/json")).map { it.first to listOf(it.second) }.toTypedArray()))

    private val files = listOf("info.txt.gz" to java.io.File.createTempFile("info", ".gz").apply { writeBytes(byteArrayOf(1, 2, 3)); deleteOnExit() })

    @Test
    fun `sends one multipart request with the bearer and reads the ref`() = runTest {
        assertEquals(DiagnosticsUploadResult.Sent("SWD-7K3M-Q9XA"), api { json("""{"ref":"SWD-7K3M-Q9XA"}""", HttpStatusCode.Created) }.upload("{}", files))
        val r = requests.single()
        assertEquals(HttpMethod.Post, r.method)
        assertEquals("/api/live/diagnostics", r.url.encodedPath)
        assertEquals("Bearer tok", r.headers[HttpHeaders.Authorization])
        assertTrue(r.body.contentType.toString().startsWith("multipart/form-data"))
        val body = bodies.single()
        assertTrue(body, Regex("name=\"?meta\"?").containsMatchIn(body))
        assertTrue(body, Regex("name=\"?info.txt.gz\"?").containsMatchIn(body))
        assertTrue(body, body.contains("filename=\"info.txt.gz\""))
    }

    @Test
    fun `maps the contract's answers and never retries`() = runTest {
        assertEquals(DiagnosticsUploadResult.TooMany(1800), api { json("{}", HttpStatusCode.TooManyRequests, listOf(HttpHeaders.RetryAfter to "1800")) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.Secret("applog-x.txt.gz"), api { json("""{"error":"secret","file":"applog-x.txt.gz"}""", HttpStatusCode.UnprocessableEntity) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.TooBig, api { json("{}", HttpStatusCode.PayloadTooLarge) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.NoAccess, api { json("{}", HttpStatusCode.Forbidden) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.NotSignedIn, api { json("{}", HttpStatusCode.Unauthorized) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.Rejected("bad meta"), api { json("""{"error":"bad meta"}""", HttpStatusCode.BadRequest) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.Failure, api { json("{}", HttpStatusCode.InternalServerError) }.upload("{}", files))
        assertEquals(DiagnosticsUploadResult.Failure, api { throw IOException("offline") }.upload("{}", files))
        assertEquals(8, requests.size)
    }

    @Test
    fun `no token sends nothing`() = runTest {
        assertEquals(DiagnosticsUploadResult.NotSignedIn, api(hasToken = false) { json("{}", HttpStatusCode.Created) }.upload("{}", files))
        assertTrue(requests.isEmpty())
    }
}
