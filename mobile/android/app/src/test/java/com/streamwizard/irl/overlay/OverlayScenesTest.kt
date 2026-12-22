package com.streamwizard.irl.overlay

import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.ApiException
import com.streamwizard.irl.net.ApiOrigin
import com.streamwizard.irl.net.createAuthenticatedHttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Test

/** SWIRL-62: the user's overlay scenes from Supabase PostgREST. */
class OverlayScenesTest {
    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val requests = mutableListOf<HttpRequestData>()

    private fun scenes(status: HttpStatusCode, body: String) = OverlayScenes(
        createAuthenticatedHttpClient(
            engine = MockEngine { request ->
                requests += request
                respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
            },
            tokenProvider = FakeTokens(),
            origins = listOf(ApiOrigin("http://localhost:54321", apiKey = "pk")),
        ),
        "http://localhost:54321/",
    )

    @Test
    fun `parses a sample response, unknown columns ignored`() {
        val body = """[
            {"id":"6f1c","name":"Just chatting","slug":"chat-0123456789abcdef","width":1280,"height":720,"is_active":true,"extra":1},
            {"id":"7a2d","name":"Main","slug":"main-0123456789abcdef","width":1920,"height":1080,"is_active":false}
        ]"""
        assertEquals(
            listOf(
                OverlayScene("6f1c", "Just chatting", "chat-0123456789abcdef", 1280, 720, isActive = true),
                OverlayScene("7a2d", "Main", "main-0123456789abcdef", 1920, 1080, isActive = false),
            ),
            OverlayScenes.parse(body),
        )
    }

    @Test
    fun `a bad body throws without quoting it`() {
        try {
            OverlayScenes.parse("""[{"id":"1","slug":"slug-secret"}]""")
            fail("expected an exception")
        } catch (e: IllegalStateException) {
            assertFalse(e.message.orEmpty().contains("slug-secret"))
            assertEquals(null, e.cause)
        }
    }

    @Test
    fun `asks for the listed columns with the bearer token and apikey`() = runTest {
        assertEquals(emptyList<OverlayScene>(), scenes(HttpStatusCode.OK, "[]").list())
        val request = requests.single()
        assertEquals("/rest/v1/overlay_scenes", request.url.encodedPath)
        assertEquals("id,name,slug,width,height,is_active", request.url.parameters["select"])
        assertEquals("name", request.url.parameters["order"])
        assertEquals("Bearer tok", request.headers[HttpHeaders.Authorization])
        assertEquals("pk", request.headers["apikey"])
    }

    @Test
    fun `an error status throws without the server body`() = runTest {
        try {
            scenes(HttpStatusCode.Unauthorized, """{"message":"JWT expired for slug-secret"}""").list()
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(401, e.status)
            assertFalse(e.message.orEmpty().contains("slug-secret"))
        }
    }
}
