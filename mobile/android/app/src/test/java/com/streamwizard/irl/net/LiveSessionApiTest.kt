package com.streamwizard.irl.net

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.http.content.TextContent
import io.ktor.client.engine.mock.MockRequestHandleScope
import java.time.Instant
import java.util.Base64
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveSessionApiTest {

    private class FakeTokens : AccessTokenProvider {
        override suspend fun accessToken() = "tok"
        override suspend fun refreshAccessToken(rejectedToken: String): String? = null
    }

    private val restUrl = "http://localhost:8080"
    private val requests = mutableListOf<HttpRequestData>()
    private val secretBytes = ByteArray(32) { (it + 1).toByte() }
    private val secretB64 = Base64.getUrlEncoder().withoutPadding().encodeToString(secretBytes)

    private fun api(
        hasToken: Boolean = true,
        handler: MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ) = LiveSessionApi(
        createAuthenticatedHttpClient(
            engine = MockEngine { request ->
                requests += request
                handler(request)
            },
            tokenProvider = FakeTokens(),
            origins = listOf(ApiOrigin("http://localhost:54321", apiKey = "k"), ApiOrigin(restUrl)),
        ),
        restUrl,
        hasAccessToken = { hasToken },
        log = {},
    )

    private fun body(
        id: String = "9f3c2a71e04b5d18",
        secret: String = secretB64,
        ingest: String = """[{"host":"192.168.1.20","port":7000}]""",
        /** The raw JSON value of latency_ms; null leaves the field out (an older rest-api). */
        latency: String? = null,
        /** The raw JSON value of expires_in; null leaves the field out (older than SWIRL-140). */
        expiresIn: String? = null,
    ) = """{"session_id":"$id","session_secret":"$secret","protocol_version":1,
        |"ingest":$ingest,"expires_at":"2026-11-21T11:00:00.000Z"${latency?.let { ",\"latency_ms\":$it" } ?: ""}${expiresIn?.let { ",\"expires_in\":$it" } ?: ""}}""".trimMargin()

    private fun renewBody(
        id: String = "9f3c2a71e04b5d18",
        expiresAt: String = "\"2026-11-24T11:00:00.000Z\"",
        expiresIn: String? = "86400",
    ) = """{"session_id":"$id","expires_at":$expiresAt${expiresIn?.let { ",\"expires_in\":$it" } ?: ""}}"""

    private fun MockRequestHandleScope.ok(b: String) =
        respond(b, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun MockRequestHandleScope.created(b: String) =
        respond(b, HttpStatusCode.Created, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun `201 is parsed and bearer goes to the rest-api origin without apikey`() = runTest {
        val result = api { created(body()) }.createSession(null)

        val session = (result as LiveSessionResult.Success).session
        assertEquals("9f3c2a71e04b5d18", session.sessionId)
        assertArrayEquals(secretBytes, session.secret)
        assertEquals(1, session.protocolVersion)
        assertEquals(listOf(IngestEndpoint("192.168.1.20", 7000)), session.ingest)
        assertEquals(Instant.parse("2026-11-21T11:00:00.000Z"), session.expiresAt)
        // No latency_ms (a rest-api older than SWIRL-133): the fallback.
        assertEquals(null, session.latencyMs)
        assertEquals(LiveSession.FALLBACK_LATENCY_MS, session.latencyBudgetMs)
        assertTrue(session.latencyIsFallback)

        val req = requests.single()
        assertEquals(HttpMethod.Post, req.method)
        assertEquals("/api/live/sessions", req.url.encodedPath)
        assertEquals("Bearer tok", req.headers[HttpHeaders.Authorization])
        assertEquals(null, req.headers["apikey"])
        // The build the rest-api's minimum-version check reads (SWIRL-149).
        assertEquals("streamwizard-live-android/${com.streamwizard.irl.BuildConfig.VERSION_NAME}", req.headers[HttpHeaders.UserAgent])
    }

    @Test
    fun `426 is UpdateRequired with the server's message, or a fallback`() = runTest {
        val msg = "This version of the StreamWizard Live app is no longer supported. Please update the app to go live."
        val upgrade = HttpStatusCode.UpgradeRequired
        assertEquals(
            LiveSessionResult.UpdateRequired(msg),
            api { respond("""{"error":"Update required","message":"$msg","min_version":"0.2.0"}""", upgrade) }.createSession(null),
        )
        for (b in listOf("not json", "{}", """{"message":"  "}""", """{"message":"${"x".repeat(301)}"}""")) {
            assertEquals(b, LiveSessionResult.UpdateRequired(LiveSessionApi.UPDATE_FALLBACK), api { respond(b, upgrade) }.createSession(null))
        }
    }

    @Test
    fun `region is sent when chosen, left out for Auto, and the answer's region is parsed`() = runTest {
        val auto = (api { created(body()) }.createSession(null) as LiveSessionResult.Success).session
        assertEquals("{}", (requests.last().body as TextContent).text)
        assertNull("older rest-api or default", auto.region)

        val withRegion = body().dropLast(1) + ""","region":"eu-west"}"""
        val picked = (api { created(withRegion) }.createSession("k-1", "eu-west") as LiveSessionResult.Success).session
        assertEquals("""{"stream_key_id":"k-1","region":"eu-west"}""", (requests.last().body as TextContent).text)
        assertEquals("eu-west", picked.region)

        val nullRegion = body().dropLast(1) + ""","region":null}"""
        assertNull((api { created(nullRegion) }.createSession(null, "gone") as LiveSessionResult.Success).session.region)
    }

    @Test
    fun `the wanted latency is sent when given, and the answer's lower one is used`() = runTest {
        // The rest-api caps at its max (SWIRL-374): asked 7500, answered 5000.
        val s = (api { created(body(latency = "5000")) }.createSession(null, null, 7_500) as LiveSessionResult.Success).session
        assertEquals("""{"latency_ms":7500}""", (requests.last().body as TextContent).text)
        assertEquals(5_000, s.latencyBudgetMs)
    }

    @Test
    fun `auto-grow sends latency_max_ms only when on, and the answer's max is the sender's budget`() = runTest {
        val off = (api { created(body(latency = "2000")) }.createSession(null, null, 2_000) as LiveSessionResult.Success).session
        assertEquals("""{"latency_ms":2000}""", (requests.last().body as TextContent).text)
        assertNull(off.latencyMaxMs)
        assertEquals(2_000, off.senderBudgetMs)

        val granted = body(latency = "2000").dropLast(1) + ""","latency_max_ms":10000}"""
        val on = (api { created(granted) }.createSession(null, null, 2_000, 10_000) as LiveSessionResult.Success).session
        assertEquals("""{"latency_ms":2000,"latency_max_ms":10000}""", (requests.last().body as TextContent).text)
        assertEquals(10_000, on.latencyMaxMs)
        assertEquals(2_000, on.latencyBudgetMs)
        assertEquals(10_000, on.senderBudgetMs)
        assertTrue(on.toString().contains("latencyMaxMs=10000"))

        // Asked but not granted (an older rest-api, or not allowed): today's behaviour.
        val notGranted = (api { created(body(latency = "2000")) }.createSession(null, null, 2_000, 10_000) as LiveSessionResult.Success).session
        assertNull(notGranted.latencyMaxMs)
        assertEquals(2_000, notGranted.senderBudgetMs)
    }

    @Test
    fun `a latency_max_ms below latency_ms or above 10000 is refused, equal is fine`() = runTest {
        for (bad in listOf("1999", "10001", "0", "-1")) {
            val b = body(latency = "2000").dropLast(1) + ""","latency_max_ms":$bad}"""
            assertEquals(bad, LiveSessionResult.Failure, api { created(b) }.createSession(null, null, 2_000, 10_000))
        }
        val equal = body(latency = "2000").dropLast(1) + ""","latency_max_ms":2000}"""
        assertEquals(2_000, (api { created(equal) }.createSession(null) as LiveSessionResult.Success).session.latencyMaxMs)
        // No latency_ms (an older answer): the max is checked against the 2000 fallback.
        val noStart = body().dropLast(1) + ""","latency_max_ms":1999}"""
        assertEquals(LiveSessionResult.Failure, api { created(noStart) }.createSession(null))
    }

    @Test
    fun `listRegions parses the list with its ping targets, and an empty one`() = runTest {
        val full = """{"regions":[{"id":"eu-west","label":"EU West","ping":{"host":"h","port":7000}},
            |{"id":"us-east","label":"US East"}],"default":"eu-west"}""".trimMargin()
        assertEquals(
            RegionsResult.Success(listOf(IngestRegion("eu-west", "EU West", IngestEndpoint("h", 7000)), IngestRegion("us-east", "US East")), "eu-west"),
            api { ok(full) }.listRegions(),
        )
        val req = requests.single()
        assertEquals(HttpMethod.Get, req.method)
        assertEquals("/api/live/regions", req.url.encodedPath)
        assertEquals("Bearer tok", req.headers[HttpHeaders.Authorization])
        assertEquals(RegionsResult.Success(emptyList(), null), api { ok("""{"regions":[],"default":null}""") }.listRegions())
    }

    @Test
    fun `a bad region entry is dropped or labelled by its id, not failing the list`() {
        val body = """{"regions":[{"id":"","label":"Blank"},{"label":"No id"},{"id":"eu-west"},
            |{"id":"us-east","label":null},{"id":"ap","label":" "},{"id":"ok","label":"OK"},
            |{"id":"p0","ping":{"host":"h","port":0}},{"id":"p1","ping":{"host":null,"port":1}},{"id":"p2","ping":{"host":"h"}}]}""".trimMargin()
        assertEquals(
            RegionsResult.Success(
                listOf(IngestRegion("eu-west", "eu-west"), IngestRegion("us-east", "us-east"), IngestRegion("ap", "ap"), IngestRegion("ok", "OK")) +
                    listOf("p0", "p1", "p2").map { IngestRegion(it, it) },
                null,
            ),
            LiveSessionApi.parseRegions(body),
        )
    }

    @Test
    fun `cloudObs gets the state, and null on errors or an unknown state`() = runTest {
        assertEquals(CloudObsState.STARTING, api { ok("""{"state":"starting"}""") }.cloudObs())
        assertEquals("/api/live/cloud-obs", requests.single().url.encodedPath)
        assertEquals(CloudObsState.NONE, api { ok("""{"state":"none"}""") }.cloudObs())
        assertNull(api { ok("""{"state":"exploded"}""") }.cloudObs())
        assertNull(api { ok("not json") }.cloudObs())
        assertNull(api { respond("", HttpStatusCode.InternalServerError) }.cloudObs())
        requests.clear()
        assertNull(api(hasToken = false) { ok("""{"state":"running"}""") }.cloudObs())
        assertTrue("no request without a token", requests.isEmpty())
    }

    @Test
    fun `startCloudObs posts and maps the answers`() = runTest {
        assertEquals(
            CloudObsStartResult.Accepted(CloudObsState.STARTING),
            api { respond("""{"state":"starting"}""", HttpStatusCode.Accepted) }.startCloudObs(),
        )
        assertEquals("/api/live/cloud-obs/start", requests.single().url.encodedPath)
        assertEquals(HttpMethod.Post, requests.single().method)
        assertEquals(CloudObsStartResult.Accepted(CloudObsState.RUNNING), api { ok("""{"state":"running"}""") }.startCloudObs())
        assertEquals(CloudObsStartResult.Failed, api { ok("""{"state":"off"}""") }.startCloudObs())
        assertEquals(CloudObsStartResult.PlanRequired, api { respond("""{"code":"plan_required"}""", HttpStatusCode.Forbidden) }.startCloudObs())
        assertEquals(
            CloudObsStartResult.StreamKeyNotGranted,
            api { respond("""{"error":"Connect Twitch in StreamWizard first","code":"stream_key_not_granted"}""", HttpStatusCode.Conflict) }.startCloudObs(),
        )
        assertEquals(CloudObsStartResult.Failed, api { respond("""{"code":"other"}""", HttpStatusCode.Conflict) }.startCloudObs())
        assertEquals(CloudObsStartResult.Failed, api { respond("""{"code":"no_instance"}""", HttpStatusCode.NotFound) }.startCloudObs())
        assertEquals(CloudObsStartResult.Failed, api { respond("", HttpStatusCode.TooManyRequests) }.startCloudObs())
        assertEquals(CloudObsStartResult.Failed, api { respond("""{"code":"failed"}""", HttpStatusCode.ServiceUnavailable) }.startCloudObs())
        requests.clear()
        assertEquals(CloudObsStartResult.Failed, api(hasToken = false) { ok("""{"state":"running"}""") }.startCloudObs())
        assertTrue("no request without a token", requests.isEmpty())
    }

    @Test
    fun `listRegions errors`() = runTest {
        assertEquals(RegionsResult.Failure, api { respond("", HttpStatusCode.InternalServerError) }.listRegions())
        assertEquals(RegionsResult.Failure, api { ok("not json") }.listRegions())
        assertEquals(RegionsResult.NotSignedIn, api { respond("", HttpStatusCode.Unauthorized) }.listRegions())
        requests.clear()
        assertEquals(RegionsResult.NotSignedIn, api(hasToken = false) { ok("{}") }.listRegions())
        assertTrue("no request without a token", requests.isEmpty())
    }

    @Test
    fun `the create answer's expires_in is optional`() = runTest {
        val without = (api { created(body()) }.createSession(null) as LiveSessionResult.Success).session
        assertNull("older rest-api", without.expiresInSeconds)
        val with = (api { created(body(expiresIn = "86400")) }.createSession(null) as LiveSessionResult.Success).session
        assertEquals(86_400L, with.expiresInSeconds)
        val zero = (api { created(body(expiresIn = "0")) }.createSession(null) as LiveSessionResult.Success).session
        assertEquals(0L, zero.expiresInSeconds)
        val explicitNull = (api { created(body(expiresIn = "null")) }.createSession(null) as LiveSessionResult.Success).session
        assertNull(explicitNull.expiresInSeconds)
        for (bad in listOf("-1", "86400.5", "\"soon\"")) {
            assertEquals(bad, LiveSessionResult.Failure, api { created(body(expiresIn = bad)) }.createSession(null))
        }
    }

    @Test
    fun `renewSession posts an empty object to the renew path and parses the answer`() = runTest {
        val result = api { ok(renewBody()) }.renewSession("9f3c2a71e04b5d18")
        assertEquals(RenewSessionResult.Renewed(Instant.parse("2026-11-24T11:00:00.000Z"), 86_400), result)
        val req = requests.single()
        assertEquals(HttpMethod.Post, req.method)
        assertEquals("/api/live/sessions/9f3c2a71e04b5d18/renew", req.url.encodedPath)
        assertEquals("Bearer tok", req.headers[HttpHeaders.Authorization])
        assertEquals("{}", (req.body as TextContent).text)
        assertEquals("application/json", req.body.contentType?.withoutParameters()?.toString())
        // A short lifetime (a test rest-api) and zero are fine too.
        assertEquals(RenewSessionResult.Renewed(Instant.parse("2026-11-24T11:00:00.000Z"), 60), api { ok(renewBody(expiresIn = "60")) }.renewSession("9f3c2a71e04b5d18"))
        assertEquals(RenewSessionResult.Renewed(Instant.parse("2026-11-24T11:00:00.000Z"), 0), api { ok(renewBody(expiresIn = "0")) }.renewSession("9f3c2a71e04b5d18"))
    }

    @Test
    fun `renewSession maps 404 to gone, 401 to not signed in, 429 and others to failed`() = runTest {
        val id = "9f3c2a71e04b5d18"
        assertEquals(RenewSessionResult.Gone, api { respond("{}", HttpStatusCode.NotFound) }.renewSession(id))
        assertEquals(RenewSessionResult.NotSignedIn(401), api { respond("{}", HttpStatusCode.Unauthorized) }.renewSession(id))
        assertEquals(
            RenewSessionResult.Failed(429, retryAfterSeconds = 30),
            api { respond("{}", HttpStatusCode.TooManyRequests, headersOf(HttpHeaders.RetryAfter, "30")) }.renewSession(id),
        )
        assertEquals(RenewSessionResult.Failed(429), api { respond("{}", HttpStatusCode.TooManyRequests) }.renewSession(id))
        assertEquals(RenewSessionResult.Failed(503), api { respond("{}", HttpStatusCode.ServiceUnavailable) }.renewSession(id))
        assertEquals(RenewSessionResult.Failed(403), api { respond("{}", HttpStatusCode.Forbidden) }.renewSession(id))
        assertEquals(RenewSessionResult.Failed(204), api { respond("", HttpStatusCode.NoContent) }.renewSession(id))
        assertEquals(RenewSessionResult.Failed(), api { throw java.io.IOException("offline") }.renewSession(id))
    }

    @Test
    fun `a malformed renew answer is a retryable failure`() = runTest {
        val bodies = listOf(
            renewBody(id = "0123456789abcdef"), // another session
            renewBody(expiresAt = "\"tomorrow\""),
            renewBody(expiresAt = "null"),
            renewBody(expiresIn = null),
            renewBody(expiresIn = "-1"),
            renewBody(expiresIn = "1.5"),
            "not json",
            "{}",
        )
        for (b in bodies) {
            assertEquals(b, RenewSessionResult.Failed(200), api { ok(b) }.renewSession("9f3c2a71e04b5d18"))
        }
    }

    @Test
    fun `renewSession sends nothing without a token or for a malformed id`() = runTest {
        assertEquals(RenewSessionResult.NotSignedIn(null), api(hasToken = false) { ok(renewBody()) }.renewSession("9f3c2a71e04b5d18"))
        assertEquals(RenewSessionResult.Gone, api { ok(renewBody()) }.renewSession("../x"))
        assertEquals(RenewSessionResult.Gone, api { ok(renewBody()) }.renewSession("9F3C2A71E04B5D18"))
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `a 401 on renew is reported after one refresh-and-retry, not more`() = runTest {
        val r = api { respond("{}", HttpStatusCode.Unauthorized) }.renewSession("9f3c2a71e04b5d18")
        assertEquals(RenewSessionResult.NotSignedIn(401), r)
        assertEquals(1, requests.size)
    }

    @Test
    fun `the session's latency_ms is its budget`() = runTest {
        for (ms in listOf(800, 4_000, 5_000, 10_000)) {
            val session = (api { created(body(latency = "$ms")) }.createSession(null) as LiveSessionResult.Success).session
            assertEquals(ms, session.latencyMs)
            assertEquals(ms, session.latencyBudgetMs)
            assertFalse(session.latencyIsFallback)
        }
        val explicitNull = (api { created(body(latency = "null")) }.createSession(null) as LiveSessionResult.Success).session
        assertEquals(LiveSession.FALLBACK_LATENCY_MS, explicitNull.latencyBudgetMs)
    }

    @Test
    fun `a latency_ms outside 800 to 10000 is refused, not clamped`() = runTest {
        for (bad in listOf("799", "10001", "0", "-1", "4000.5", "\"fast\"")) {
            assertEquals(bad, LiveSessionResult.Failure, api { created(body(latency = bad)) }.createSession(null))
        }
    }

    @Test
    fun `403 is InvalidStreamKey`() = runTest {
        val r = api { respond("""{"error":"Invalid stream key"}""", HttpStatusCode.Forbidden) }.createSession(null)
        assertEquals(LiveSessionResult.InvalidStreamKey, r)
    }

    @Test
    fun `the answer's stream_key_id is the session's key id`() = runTest {
        val withKey = body().dropLast(1) + ""","stream_key_id":"k-9"}"""
        assertEquals("k-9", (api { created(withKey) }.createSession(null) as LiveSessionResult.Success).session.keyId)
        assertNull((api { created(body()) }.createSession(null) as LiveSessionResult.Success).session.keyId)
    }

    @Test
    fun `422 no_key and key_required are their own results, another 422 is a failure`() = runTest {
        val unprocessable = HttpStatusCode.UnprocessableEntity
        assertEquals(LiveSessionResult.NoKey, api { respond("""{"error":"No ingest key","code":"no_key"}""", unprocessable) }.createSession(null))
        assertEquals(LiveSessionResult.KeyRequired, api { respond("""{"code":"key_required"}""", unprocessable) }.createSession(null))
        for (b in listOf("""{"code":"other"}""", "{}", "not json")) {
            assertEquals(b, LiveSessionResult.Failure, api { respond(b, unprocessable) }.createSession(null))
        }
    }

    @Test
    fun `keys lists ids and labels, drops entries without an id, and maps errors`() = runTest {
        val body = """{"keys":[{"id":"a1","label":"Main"},{"id":"b2","label":" "},{"label":"No id"},{"id":"","label":"Blank"}]}"""
        assertEquals(KeysResult.Success(listOf(IngestKey("a1", "Main"), IngestKey("b2", "b2"))), api { ok(body) }.keys())
        val req = requests.single()
        assertEquals(HttpMethod.Get, req.method)
        assertEquals("/api/live/keys", req.url.encodedPath)
        assertEquals(KeysResult.Success(emptyList()), api { ok("""{"keys":[]}""") }.keys())
        assertEquals(KeysResult.Failure, api { ok("not json") }.keys())
        assertEquals(KeysResult.Failure, api { respond("", HttpStatusCode.InternalServerError) }.keys())
        assertEquals(KeysResult.NotSignedIn, api { respond("", HttpStatusCode.Unauthorized) }.keys())
        requests.clear()
        assertEquals(KeysResult.NotSignedIn, api(hasToken = false) { ok(body) }.keys())
        assertTrue("no request without a token", requests.isEmpty())
    }

    @Test
    fun `429 carries Retry-After`() = runTest {
        val r = api {
            respond("{}", HttpStatusCode.TooManyRequests, headersOf(HttpHeaders.RetryAfter, "42"))
        }.createSession(null)
        assertEquals(LiveSessionResult.RateLimited(42), r)
    }

    @Test
    fun `429 without Retry-After`() = runTest {
        val r = api { respond("{}", HttpStatusCode.TooManyRequests) }.createSession(null)
        assertEquals(LiveSessionResult.RateLimited(null), r)
    }

    @Test
    fun `401 is NotSignedIn and 503 is Unavailable`() = runTest {
        assertEquals(
            LiveSessionResult.NotSignedIn,
            api { respond("{}", HttpStatusCode.Unauthorized) }.createSession(null),
        )
        assertEquals(
            LiveSessionResult.Unavailable,
            api { respond("{}", HttpStatusCode.ServiceUnavailable) }.createSession(null),
        )
    }

    @Test
    fun `malformed responses are Failure`() = runTest {
        val short = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(16))
        val bodies = listOf(
            body(id = "9F3C2A71E04B5D18"),
            body(id = "abc"),
            body(secret = short),
            body(secret = "not base64 !!"),
            body(ingest = "[]"),
            body(ingest = """[{"host":"h","port":0}]"""),
            body(ingest = """[{"host":"h","port":65536}]"""),
            "not json",
        )
        for (b in bodies) {
            assertEquals(b, LiveSessionResult.Failure, api { created(b) }.createSession(null))
        }
    }

    @Test
    fun `network error is Failure`() = runTest {
        val r = api { throw java.io.IOException("boom") }.createSession(null)
        assertEquals(LiveSessionResult.Failure, r)
    }

    @Test
    fun `endSession posts to the end path`() = runTest {
        val result = api { respond("", HttpStatusCode.NoContent) }.endSession("9f3c2a71e04b5d18")
        assertEquals(EndSessionResult.Ended, result)
        assertEquals("/api/live/sessions/9f3c2a71e04b5d18/end", requests.single().url.encodedPath)
        assertEquals("Bearer tok", requests.single().headers[HttpHeaders.Authorization])
    }

    @Test
    fun `endSession rejects a malformed id without a request`() = runTest {
        assertEquals(EndSessionResult.Failed(null), api { respond("", HttpStatusCode.NoContent) }.endSession("../x"))
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `without an access token nothing is sent`() = runTest {
        val noToken = api(hasToken = false) { respond("", HttpStatusCode.NoContent) }
        assertEquals(EndSessionResult.AuthFailure(null), noToken.endSession("9f3c2a71e04b5d18"))
        assertEquals(LiveSessionResult.NotSignedIn, noToken.createSession(null))
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `endSession maps statuses to ended, auth failure, retryable and failed`() = runTest {
        val id = "9f3c2a71e04b5d18"
        assertEquals(EndSessionResult.Ended, api { respond("", HttpStatusCode.NotFound) }.endSession(id))
        assertEquals(EndSessionResult.AuthFailure(401), api { respond("{}", HttpStatusCode.Unauthorized) }.endSession(id))
        assertEquals(EndSessionResult.Retryable(503), api { respond("{}", HttpStatusCode.ServiceUnavailable) }.endSession(id))
        assertEquals(
            EndSessionResult.Retryable(429, retryAfterSeconds = 30),
            api { respond("{}", HttpStatusCode.TooManyRequests, headersOf(HttpHeaders.RetryAfter, "30")) }.endSession(id),
        )
        assertEquals(EndSessionResult.Failed(403), api { respond("{}", HttpStatusCode.Forbidden) }.endSession(id))
        assertEquals(EndSessionResult.Retryable(), api { throw java.io.IOException("offline") }.endSession(id))
    }

    @Test
    fun `a 401 on end is reported after one refresh-and-retry, not more`() = runTest {
        requests.clear()
        val r = api { respond("{}", HttpStatusCode.Unauthorized) }.endSession("9f3c2a71e04b5d18")
        assertEquals(EndSessionResult.AuthFailure(401), r)
        // FakeTokens.refreshAccessToken returns null: BearerAuth does not retry without a new token.
        assertEquals(1, requests.size)
    }

    @Test
    fun `toString redacts the secret and wipe zeroes it`() {
        val session = LiveSession("9f3c2a71e04b5d18", secretBytes.copyOf(), 1, listOf(IngestEndpoint("h", 1)), Instant.EPOCH)
        val text = session.toString()
        assertFalse(text.contains(secretB64))
        assertFalse(text.contains(secretBytes.joinToString(", ")))
        assertFalse(text.contains(secretBytes.joinToString(",")))
        assertTrue(text.contains("redacted"))

        session.wipe()
        assertTrue(session.secret.all { it == 0.toByte() })
        assertEquals(32, session.secret.size)
    }

    @Test
    fun `the stream id and recovering are sent, and left out when there are none`() = runTest {
        api { created(body()) }.createSession(null, streamId = "s-1", recovering = true)
        assertEquals("""{"stream_id":"s-1","recovering":true}""", (requests.last().body as TextContent).text)
        api { created(body()) }.createSession(null, streamId = "s-1")
        assertEquals("""{"stream_id":"s-1"}""", (requests.last().body as TextContent).text)
    }

    @Test
    fun `only 409 live_elsewhere means another phone, any other 409 and a 404 are failures`() = runTest {
        val conflict = HttpStatusCode.Conflict
        val elsewhere = """{"error":"Another phone is live with this stream key","code":"live_elsewhere"}"""
        assertEquals(LiveSessionResult.LiveElsewhere, api { respond(elsewhere, conflict) }.createSession(null))
        for (b in listOf("""{"code":"other"}""", "{}", "not json")) {
            assertEquals(b, LiveSessionResult.Failure, api { respond(b, conflict) }.createSession(null))
        }
        assertEquals(LiveSessionResult.Failure, api { respond(elsewhere, HttpStatusCode.NotFound) }.createSession(null))
    }
}
