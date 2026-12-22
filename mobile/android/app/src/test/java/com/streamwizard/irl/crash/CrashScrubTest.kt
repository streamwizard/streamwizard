package com.streamwizard.irl.crash

import io.sentry.Breadcrumb
import io.sentry.Hint
import io.sentry.Sentry
import io.sentry.SentryEnvelope
import io.sentry.SentryOptions
import io.sentry.transport.ITransport
import io.sentry.transport.RateLimiter
import java.io.ByteArrayOutputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SWIRL-125: a crash report made during a live session carries no secret. Runs the real Sentry
 * client (event processors, [CrashReporting.configure]'s callbacks, serializer) with a transport
 * that keeps the envelopes instead of sending them, then looks for every secret in the JSON.
 */
class CrashScrubTest {
    private val sent = mutableListOf<SentryEnvelope>()
    private lateinit var options: SentryOptions

    private val transport = object : ITransport {
        override fun send(envelope: SentryEnvelope, hint: Hint) {
            sent += envelope
        }

        override fun flush(timeoutMillis: Long) = Unit
        override fun getRateLimiter(): RateLimiter = RateLimiter(options)
        override fun close(isRestarting: Boolean) = Unit
        override fun close() = Unit
    }

    @After
    fun closeSentry() = Sentry.close()

    @Test
    fun aReportFromALiveSessionCarriesNoSecret() {
        // Made-up values in the shapes a live session handles.
        val streamKey = "live_48151623_Q7zXk2PmA9sLw4"
        val sessionId = "4f9a1c2b3d4e5f60"
        val sessionSecret = "q83vEjRWeJCrze8SNFZ4mpq83vEjRWeJCrze8SNFZ4k"
        val accessToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl"
        val srtUrl = "srt://203.0.113.7:7000?streamid=#!::r=$streamKey,s=$sessionId&passphrase=hunter22hunter22"
        // What LiveSessionApi remembers when the session starts.
        LiveSecrets.remember(streamKey, sessionId)
        Sentry.init { o ->
            o.dsn = "https://public@sentry.invalid/1"
            o.setTransportFactory { _, _ -> transport }
            CrashReporting.configure(o)
            options = o
        }

        Sentry.addBreadcrumb("going live with $streamKey via $srtUrl")
        Sentry.addBreadcrumb(
            Breadcrumb.http("https://api.example/api/live/sessions?access_token=$accessToken", "POST")
                .apply { setData("body", "{\"session_secret\":\"$sessionSecret\",\"session_id\":\"$sessionId\"}") },
        )
        Sentry.setExtra("last error", "Authorization: Bearer $accessToken")
        Sentry.setTag("session", sessionId)
        Sentry.captureException(IllegalStateException("ingest refused key $streamKey (session $sessionId)"))
        CrashReporting.rustPanic("Rust panic on thread 'swl-sender' at crates/sender/src/x.rs:1:1: no route for $sessionId")

        assertEquals(2, sent.size)
        val json = sent.joinToString("\n") { env ->
            ByteArrayOutputStream().also { options.serializer.serialize(env, it) }.toString(Charsets.UTF_8)
        }
        // The reports themselves went out, with their stories.
        assertTrue(json, json.contains("ingest refused key"))
        assertTrue(json, json.contains("RustPanic") && json.contains("crates/sender/src/x.rs:1:1"))
        assertTrue(json, json.contains("going live with") && json.contains("last error") && json.contains("api/live/sessions"))
        for (secret in listOf(streamKey, sessionId, sessionSecret, accessToken, "hunter22", "203.0.113.7")) {
            assertFalse("$secret leaked:\n$json", json.contains(secret))
        }
    }

    @Test
    fun theStreamKeyOutlivesManySessions() {
        val streamKey = "live_77_KeyThatStaysAllNight"
        // Every session start: createSession(streamKey), then the new session id.
        repeat(40) {
            LiveSecrets.remember(streamKey)
            LiveSecrets.remember("session-id-%02d".format(it))
            assertEquals("session $it", "key <redacted>", LiveSecrets.mask("key $streamKey"))
        }
    }

    @Test
    fun liveSecretsSkipsShortValuesAndKeepsTheNewest() {
        LiveSecrets.remember("abc", null, "first-secret-value")
        assertEquals("abc <redacted>", LiveSecrets.mask("abc first-secret-value"))
        repeat(16) { LiveSecrets.remember("filler-secret-$it") }
        assertEquals("first-secret-value", LiveSecrets.mask("first-secret-value"))
        assertEquals("<redacted>", LiveSecrets.mask("filler-secret-15"))
    }
}
