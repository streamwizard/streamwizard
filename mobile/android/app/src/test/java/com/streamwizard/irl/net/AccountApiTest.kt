package com.streamwizard.irl.net

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.HttpTimeoutCapability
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

/** SWIRL-429: `GET` and `DELETE /api/account`. */
class AccountApiTest {

    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(hasToken: Boolean = true, handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) = AccountApi(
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
    )

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `status sends the bearer and reads web_setup`() = runTest {
        assertEquals(AccountStatusResult.Ok(true), api { json("""{"web_setup":true}""") }.status())
        val request = requests.single()
        assertEquals(HttpMethod.Get, request.method)
        assertEquals("/api/account", request.url.encodedPath)
        assertEquals("Bearer tok", request.headers[HttpHeaders.Authorization])
        assertEquals(AccountStatusResult.Ok(false), api { json("""{"web_setup":false,"extra":1}""") }.status())
    }

    @Test
    fun `status errors`() = runTest {
        assertEquals(AccountStatusResult.NotSignedIn, api { json("{}", HttpStatusCode.Unauthorized) }.status())
        assertEquals(AccountStatusResult.Failure, api { json("""{"error":"x"}""", HttpStatusCode.InternalServerError) }.status())
        assertEquals(AccountStatusResult.Failure, api { json("not json") }.status())
        assertEquals(AccountStatusResult.Failure, api { throw IOException("offline") }.status())
    }

    @Test
    fun `no token sends nothing`() = runTest {
        assertEquals(AccountStatusResult.NotSignedIn, api(hasToken = false) { json("{}") }.status())
        assertEquals(DeleteAccountResult.NotSignedIn, api(hasToken = false) { json("{}") }.delete())
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `delete sends the bearer and maps statuses`() = runTest {
        assertEquals(DeleteAccountResult.Deleted, api { respond("", HttpStatusCode.NoContent) }.delete())
        val request = requests.single()
        assertEquals(HttpMethod.Delete, request.method)
        assertEquals("/api/account", request.url.encodedPath)
        assertEquals("Bearer tok", request.headers[HttpHeaders.Authorization])
        assertEquals(DeleteAccountResult.NotSignedIn, api { json("{}", HttpStatusCode.Unauthorized) }.delete())
        assertEquals(DeleteAccountResult.Failure, api { json("""{"error":"x"}""", HttpStatusCode.InternalServerError) }.delete())
        assertEquals(DeleteAccountResult.Failure, api { throw IOException("offline") }.delete())
    }

    @Test
    fun `delete waits as long as the server may take, 90 s, and status does not`() = runTest {
        api { respond("", HttpStatusCode.NoContent) }.delete()
        val timeout = requests.single().getCapabilityOrNull(HttpTimeoutCapability)
        assertEquals(95_000L, timeout?.requestTimeoutMillis)
        assertEquals(95_000L, timeout?.socketTimeoutMillis)
        requests.clear()
        api { json("""{"web_setup":true}""") }.status()
        assertEquals(15_000L, requests.single().getCapabilityOrNull(HttpTimeoutCapability)?.requestTimeoutMillis)
    }
}
