package com.streamwizard.irl.workflows

import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.ApiOrigin
import com.streamwizard.irl.net.createAuthenticatedHttpClient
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
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The workflow buttons: the two calls to the rest-api, and what a tap does. */
@OptIn(ExperimentalCoroutinesApi::class)
class WorkflowButtonsTest {
    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(hasToken: Boolean = true, handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) = WorkflowButtonsApi(
        createAuthenticatedHttpClient(
            engine = MockEngine { request -> requests += request; handler(request) },
            tokenProvider = FakeTokens(),
            origins = listOf(ApiOrigin(restUrl)),
        ),
        restUrl,
        hasAccessToken = { hasToken },
    )

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `the list is read with the bearer`() = runTest {
        val result = api { json("""{"buttons":[{"id":"w1","name":"Hype","icon":"flame","color":"red","new":1}]}""") }.list()
        assertEquals(WorkflowButtonsResult.Ok(listOf(WorkflowButton("w1", "Hype", "flame", "red"))), result)
        assertEquals("/api/workflow-buttons", requests.single().url.encodedPath)
        assertEquals("Bearer tok", requests.single().headers[HttpHeaders.Authorization])
    }

    @Test
    fun `list errors`() = runTest {
        assertEquals(WorkflowButtonsResult.NotSignedIn, api { json("{}", HttpStatusCode.Unauthorized) }.list())
        assertEquals(WorkflowButtonsResult.Unsupported, api { json("{}", HttpStatusCode.NotFound) }.list())
        assertEquals(WorkflowButtonsResult.Failure, api { json("not json") }.list())
        assertEquals(WorkflowButtonsResult.Failure, api { throw IOException("offline") }.list())
    }

    @Test
    fun `a press sends its id and maps the answers`() = runTest {
        assertEquals(PressResult.SENT, api { json("""{"ok":true}""", HttpStatusCode.Accepted) }.press("w1", "p1"))
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("/api/workflow-buttons/w1/press", request.url.encodedPath)
        assertEquals("""{"press_id":"p1"}""", request.body.toByteArray().decodeToString())
        assertEquals(PressResult.GONE, api { json("{}", HttpStatusCode.NotFound) }.press("w1", "p1"))
        assertEquals(PressResult.RATE_LIMITED, api { json("{}", HttpStatusCode.TooManyRequests) }.press("w1", "p1"))
        assertEquals(PressResult.FAILED, api { json("{}", HttpStatusCode.ServiceUnavailable) }.press("w1", "p1"))
        assertEquals(PressResult.NO_ANSWER, api { throw IOException("offline") }.press("w1", "p1"))
    }

    @Test
    fun `no token sends nothing`() = runTest {
        val api = api(hasToken = false) { json("{}") }
        assertEquals(WorkflowButtonsResult.NotSignedIn, api.list())
        assertEquals(PressResult.NOT_SIGNED_IN, api.press("w1", "p1"))
        assertTrue(requests.isEmpty())
    }

    private val hype = WorkflowButton("w1", "Hype")

    private class FakeBackend(vararg answers: PressResult) : WorkflowButtonsBackend {
        val left = answers.toMutableList()
        val pressIds = mutableListOf<String>()
        var list: WorkflowButtonsResult = WorkflowButtonsResult.Ok(emptyList())
        var lists = 0
        override suspend fun list() = list.also { lists++ }
        override suspend fun press(id: String, pressId: String): PressResult {
            pressIds += pressId
            return left.removeAt(0)
        }
    }

    @Test
    fun `a double tap is one press, and the check mark goes away`() = runTest {
        val backend = FakeBackend(PressResult.SENT, PressResult.SENT)
        val said = mutableListOf<String>()
        val workflows = WorkflowButtons(backend, this)
        workflows.press(hype, said::add)
        workflows.press(hype, said::add)
        assertEquals(mapOf("w1" to PressState.SENDING), workflows.view.value.presses)
        runCurrent()
        assertEquals(mapOf("w1" to PressState.SENT), workflows.view.value.presses)
        workflows.press(hype, said::add)
        advanceTimeBy(WorkflowButtons.SENT_SHOWS_MS + 1)
        assertTrue(workflows.view.value.presses.isEmpty())
        workflows.press(hype, said::add)
        advanceUntilIdle()
        assertEquals(2, backend.pressIds.toSet().size)
        assertEquals(2, backend.pressIds.size)
        assertTrue(said.isEmpty())
    }

    @Test
    fun `without an answer the same press goes once more`() = runTest {
        val backend = FakeBackend(PressResult.NO_ANSWER, PressResult.NO_ANSWER)
        val said = mutableListOf<String>()
        WorkflowButtons(backend, this).press(hype, said::add)
        advanceUntilIdle()
        assertEquals(2, backend.pressIds.size)
        assertEquals(1, backend.pressIds.toSet().size)
        assertEquals(listOf("No internet. \"Hype\" may not have started"), said)
    }

    @Test
    fun `a button that is gone says so and the list is read again`() = runTest {
        val backend = FakeBackend(PressResult.GONE)
        val said = mutableListOf<String>()
        val workflows = WorkflowButtons(backend, this)
        workflows.press(hype, said::add)
        advanceUntilIdle()
        assertEquals(listOf("\"Hype\" is switched off on the website"), said)
        assertEquals(1, backend.lists)
        assertEquals(emptyList<WorkflowButton>(), workflows.view.value.buttons)
    }

    @Test
    fun `a failed read keeps the buttons, signed out drops them`() = runTest {
        val backend = FakeBackend()
        val workflows = WorkflowButtons(backend, this)
        backend.list = WorkflowButtonsResult.Ok(listOf(hype))
        workflows.load()
        backend.list = WorkflowButtonsResult.Failure
        workflows.load()
        assertEquals(listOf(hype), workflows.view.value.buttons)
        backend.list = WorkflowButtonsResult.NotSignedIn
        workflows.load()
        assertEquals(WorkflowButtonsView(available = false), workflows.view.value)
    }
}
