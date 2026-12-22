package com.streamwizard.irl.net

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AuthenticatedHttpClientTest {

    private class FakeTokens(var token: String?, private val refreshed: String?) : AccessTokenProvider {
        val refreshCalls = mutableListOf<String>()
        override suspend fun accessToken() = token
        override suspend fun refreshAccessToken(rejectedToken: String): String? {
            refreshCalls += rejectedToken
            token = refreshed
            return refreshed
        }
    }

    private val supabaseUrl = "http://localhost:54321"
    private val requests = mutableListOf<HttpRequestData>()

    private fun client(
        tokens: AccessTokenProvider,
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ) = createAuthenticatedHttpClient(
        engine = MockEngine { request ->
            requests += request
            handler(request)
        },
        tokenProvider = tokens,
        origins = listOf(ApiOrigin(supabaseUrl, apiKey = "publishable-key")),
    )

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `adds bearer token and apikey for the trusted origin`() = runTest {
        val http = client(FakeTokens("t1", "t2")) { json("{}") }

        http.get("$supabaseUrl/auth/v1/user")

        assertEquals("Bearer t1", requests.single().headers[HttpHeaders.Authorization])
        assertEquals("publishable-key", requests.single().headers["apikey"])
    }

    @Test
    fun `refreshes once on 401 and retries with the new token`() = runTest {
        val tokens = FakeTokens("expired", "fresh")
        val http = client(tokens) { request ->
            if (request.headers[HttpHeaders.Authorization] == "Bearer fresh") json("""{"ok":true}""")
            else json("""{"msg":"expired"}""", HttpStatusCode.Unauthorized)
        }

        val response = http.get("$supabaseUrl/auth/v1/user")

        assertEquals(HttpStatusCode.OK, response.status)
        assertEquals("""{"ok":true}""", response.bodyAsText())
        assertEquals(listOf("expired"), tokens.refreshCalls)
        assertEquals(listOf("Bearer expired", "Bearer fresh"), requests.map { it.headers[HttpHeaders.Authorization] })
    }

    @Test
    fun `second 401 is returned without another refresh`() = runTest {
        val tokens = FakeTokens("expired", "still-bad")
        val http = client(tokens) { json("""{"msg":"nope"}""", HttpStatusCode.Unauthorized) }

        val response = http.get("$supabaseUrl/auth/v1/user")

        assertEquals(HttpStatusCode.Unauthorized, response.status)
        assertEquals(1, tokens.refreshCalls.size)
        assertEquals(2, requests.size)
    }

    @Test
    fun `failed refresh returns the original 401 without retrying`() = runTest {
        val tokens = FakeTokens("expired", refreshed = null)
        val http = client(tokens) { json("{}", HttpStatusCode.Unauthorized) }

        val response = http.get("$supabaseUrl/auth/v1/user")

        assertEquals(HttpStatusCode.Unauthorized, response.status)
        assertEquals(1, tokens.refreshCalls.size)
        assertEquals(1, requests.size)
    }

    @Test
    fun `signed out sends no bearer and does not refresh`() = runTest {
        val tokens = FakeTokens(token = null, refreshed = "x")
        val http = client(tokens) { json("{}", HttpStatusCode.Unauthorized) }

        http.get("$supabaseUrl/auth/v1/user")

        assertNull(requests.single().headers[HttpHeaders.Authorization])
        assertTrue(tokens.refreshCalls.isEmpty())
    }

    @Test
    fun `other origins get no credentials`() = runTest {
        val tokens = FakeTokens("t1", "t2")
        val http = client(tokens) { json("{}", HttpStatusCode.Unauthorized) }

        http.get("https://example.com/anything")
        http.get("http://localhost:9999/auth/v1/user") // same host, other port

        requests.forEach {
            assertNull(it.headers[HttpHeaders.Authorization])
            assertNull(it.headers["apikey"])
        }
        assertTrue(tokens.refreshCalls.isEmpty())
    }

    @Test
    fun `user api parses the user`() = runTest {
        val http = client(FakeTokens("t1", null)) {
            json("""{"id":"u-1","email":"me@example.com","aud":"authenticated","user_metadata":{"full_name":"Cool"}}""")
        }

        val user = SupabaseUserApi(http, supabaseUrl).currentUser()

        assertEquals("u-1", user.id)
        assertEquals("me@example.com", user.email)
        assertEquals("$supabaseUrl/auth/v1/user", requests.single().url.toString())
    }

    @Test
    fun `user api surfaces the server error after the retry`() = runTest {
        val http = client(FakeTokens("t1", null)) {
            json("""{"code":401,"error_code":"bad_jwt","msg":"invalid JWT"}""", HttpStatusCode.Unauthorized)
        }

        try {
            SupabaseUserApi(http, supabaseUrl).currentUser()
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(401, e.status)
            assertEquals("invalid JWT", e.message)
        }
    }
}
