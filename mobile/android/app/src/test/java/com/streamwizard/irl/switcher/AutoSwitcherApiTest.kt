package com.streamwizard.irl.switcher

import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.ApiOrigin
import com.streamwizard.irl.net.createAuthenticatedHttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-491: `/api/auto-switcher` on the rest-api. */
class AutoSwitcherApiTest {
    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(hasToken: Boolean = true, handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) = AutoSwitcherApi(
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

    private val body get() = (requests.last().body as TextContent).text

    @Test
    fun `read sends the bearer and parses the view`() = runTest {
        val result = api { json(SwitcherSettingsTest.FULL) }.read()
        assertEquals("city", (result as SwitcherResult.Ok).settings.place)
        assertEquals(HttpMethod.Get, requests.single().method)
        assertEquals("/api/auto-switcher", requests.single().url.encodedPath)
        assertEquals("Bearer tok", requests.single().headers[HttpHeaders.Authorization])
    }

    @Test
    fun `writes send only the change`() = runTest {
        val a = api { json(SwitcherSettingsTest.FULL) }
        a.change(SwitcherChange.Place("remote"))
        assertEquals("/api/auto-switcher/place" to """{"place":"remote"}""", requests.last().url.encodedPath to body)
        assertEquals(HttpMethod.Put, requests.last().method)
        a.change(SwitcherChange.FrozenTime(7))
        assertEquals("/api/auto-switcher/frozen-time" to """{"frozen_s":7}""", requests.last().url.encodedPath to body)
        a.hold("s-cam", null)
        assertEquals("/api/auto-switcher/hold" to """{"scene_uuid":"s-cam","scene_name":null}""", requests.last().url.encodedPath to body)
        a.release()
        assertEquals(HttpMethod.Delete, requests.last().method)
        assertEquals("/api/auto-switcher/hold", requests.last().url.encodedPath)
    }

    @Test
    fun `answers become clear results`() = runTest {
        suspend fun read(status: HttpStatusCode, body: String) = api { json(body, status) }.read()
        assertEquals(SwitcherResult.Unsupported, read(HttpStatusCode.NotFound, """{"error":"Not Found"}"""))
        assertEquals(SwitcherResult.NoSetup, read(HttpStatusCode.NotFound, """{"error":"no_setup"}"""))
        assertEquals(SwitcherResult.Off, read(HttpStatusCode.Conflict, """{"error":"switcher_off"}"""))
        assertEquals(SwitcherResult.NoOwnValues, read(HttpStatusCode.Conflict, """{"error":"no_own_values"}"""))
        assertEquals(SwitcherResult.RateLimited, read(HttpStatusCode.TooManyRequests, """{"error":"rate_limited"}"""))
        assertEquals(SwitcherResult.NotSignedIn, read(HttpStatusCode.Unauthorized, "{}"))
        assertEquals(SwitcherResult.Failure, read(HttpStatusCode.InternalServerError, "{}"))
        assertEquals(SwitcherResult.Failure, read(HttpStatusCode.OK, "not json"))
        assertEquals(SwitcherResult.Failure, api { throw IOException("offline") }.read())
    }

    @Test
    fun `a write without a plan is its own result, any other 403 a failure`() = runTest {
        val noPlan = api { json("""{"error":"no_plan","message":"This needs an active Cloud OBS plan."}""", HttpStatusCode.Forbidden) }
        assertEquals(SwitcherResult.NoPlan, noPlan.change(SwitcherChange.Place("move")))
        assertEquals(SwitcherResult.NoPlan, noPlan.change(SwitcherChange.FrozenTime(5)))
        assertEquals(SwitcherResult.NoPlan, noPlan.hold("s-cam", null))
        val other = api { json("""{"error":"forbidden"}""", HttpStatusCode.Forbidden) }
        assertEquals(SwitcherResult.Failure, other.change(SwitcherChange.Place("move")))
        assertEquals(SwitcherResult.Failure, other.hold("s-cam", null))
    }

    @Test
    fun `nothing goes out without a token`() = runTest {
        assertEquals(SwitcherResult.NotSignedIn, api(hasToken = false) { json("{}") }.read())
        assertTrue(requests.isEmpty())
    }
}
