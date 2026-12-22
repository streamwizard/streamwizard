package com.streamwizard.irl.net

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-431: `POST /api/live/cloud-obs/session`. */
class CloudObsSessionApiTest {

    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()
    private val logs = mutableListOf<String>()
    private val wsUrl = "wss://node.example/obs/instances/i1/ws?ticket=secret-ticket"

    private fun api(hasToken: Boolean = true, handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) = CloudObsSessionApi(
        createAuthenticatedHttpClient(
            engine = MockEngine { request ->
                requests += request
                handler(request)
            },
            tokenProvider = FakeTokens(),
            origins = listOf(ApiOrigin(restUrl)),
        ),
        restUrl,
        hasAccessToken = { hasToken },
        log = { logs += it },
    )

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `a 200 gives the socket url, asked with the bearer`() = runTest {
        val result = api { json("""{"wsUrl":"$wsUrl"}""") }.sessionUrl()
        assertEquals(ObsCommandResult.Ok(ObsSessionUrl(wsUrl)), result)
        assertFalse("the ticket never prints", "ticket" in "$result")
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("/api/live/cloud-obs/session", request.url.encodedPath)
        assertEquals("Bearer tok", request.headers[HttpHeaders.Authorization])
    }

    @Test
    fun `a malformed 200 is FAILED and the url is never logged`() = runTest {
        for (body in listOf("not json", "{}", """{"wsUrl":""}""")) {
            assertEquals(body, ObsCommandResult.Failed(ObsCommandError.FAILED), api { json(body) }.sessionUrl())
        }
        api { json("""{"wsUrl":"$wsUrl"}""") }.sessionUrl()
        assertFalse(logs.any { "ticket" in it })
    }

    @Test
    fun `error statuses map to their codes`() = runTest {
        val cases = mapOf(
            HttpStatusCode.BadRequest to ObsCommandError.FAILED,
            HttpStatusCode.Unauthorized to ObsCommandError.NOT_SIGNED_IN,
            HttpStatusCode.NotFound to ObsCommandError.NO_INSTANCE,
            HttpStatusCode.Conflict to ObsCommandError.NOT_RUNNING,
            HttpStatusCode.UnprocessableEntity to ObsCommandError.FAILED,
            HttpStatusCode.TooManyRequests to ObsCommandError.RATE_LIMITED,
            HttpStatusCode.BadGateway to ObsCommandError.UNREACHABLE,
            HttpStatusCode.InternalServerError to ObsCommandError.FAILED,
        )
        for ((status, error) in cases) {
            assertEquals(status.toString(), ObsCommandResult.Failed(error), api { json("""{"error":"x"}""", status) }.sessionUrl())
        }
    }

    @Test
    fun `a failed call is FAILED and logs only the exception class`() = runTest {
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), api { throw java.io.IOException("refused: $wsUrl") }.sessionUrl())
        assertEquals(listOf("cloud obs session failed: IOException"), logs)
    }

    @Test
    fun `nothing is sent without a token`() = runTest {
        assertEquals(ObsCommandResult.Failed(ObsCommandError.NOT_SIGNED_IN), api(hasToken = false) { json("{}") }.sessionUrl())
        assertTrue(requests.isEmpty())
    }
}
