package com.streamwizard.irl.phone

import com.streamwizard.irl.net.AccessTokenProvider
import com.streamwizard.irl.net.ApiOrigin
import com.streamwizard.irl.net.createAuthenticatedHttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpStatusCode
import java.io.File
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A photo on its way: slowly, after the stream, and never lost by a bad connection. */
@OptIn(ExperimentalCoroutinesApi::class)
class PhotoOutboxTest {
    @get:Rule val folder = TemporaryFolder()

    private var link = PhotoLink(live = true, videoKbps = 1_600, maxKbps = 6_000)
    private val sent = mutableListOf<String>()
    private val got = mutableMapOf<String, ByteArray>()

    /** What the server does with a piece when nothing is wrong. */
    private fun take(id: String, from: Int, size: Int, piece: ByteArray): PieceAnswer {
        val all = got.getOrDefault(id, ByteArray(0)).copyOf(from) + piece
        got[id] = all
        return if (all.size == size) PieceAnswer.Done else PieceAnswer.Have(all.size)
    }

    private fun TestScope.outbox(server: (String, Int, Int, ByteArray) -> PieceAnswer = ::take) = PhotoOutbox(
        folder.root,
        { link },
        { id, from, size, piece -> sent += "$id $from+${piece.size} at $currentTime"; server(id, from, size, piece) },
        { NOW + currentTime },
        backgroundScope,
    )

    private fun photo(bytes: Int) = ByteArray(bytes) { it.toByte() }

    private fun waiting(id: String, bytes: Int = 10, ageMs: Long = 0) = File(folder.root, "$id.webp").apply {
        writeBytes(photo(bytes))
        setLastModified(NOW - ageMs)
    }

    @Test
    fun `in pieces, at a tenth of the video's speed`() = runTest {
        val outbox = outbox()
        outbox.add("a", photo(50_000))
        advanceTimeBy(10_000)
        // 1,600 kbit/s of video leaves the photo 20,000 bytes a second, the requests themselves included.
        assertEquals(listOf("a 0+16000 at 0", "a 16000+16000 at 850", "a 32000+16000 at 1700", "a 48000+2000 at 2550"), sent)
        assertArrayEquals(photo(50_000), got["a"])
        assertEquals(emptyList<File>(), folder.root.listFiles()!!.toList())
    }

    @Test
    fun `stops while the stream has trouble and goes on where it was`() = runTest {
        val outbox = outbox()
        outbox.add("a", photo(20_000))
        advanceTimeBy(100)
        link = link.copy(struggling = true)
        advanceTimeBy(60_000)
        assertEquals(1, sent.size)
        link = link.copy(struggling = false)
        advanceTimeBy(2_000)
        assertEquals("a 16000+4000", sent.last().substringBefore(" at"))
        assertArrayEquals(photo(20_000), got["a"])
    }

    @Test
    fun `without a stream nothing holds it back`() = runTest {
        link = PhotoLink(live = false)
        outbox().add("a", photo(150_000))
        runCurrent()
        assertEquals(listOf("a 0+64000 at 0", "a 64000+64000 at 0", "a 128000+22000 at 0"), sent)
    }

    @Test
    fun `no connection, tries again with more time in between`() = runTest {
        outbox { _, _, _, _ -> PieceAnswer.Later }.add("a", photo(10))
        advanceTimeBy(20_000)
        assertEquals(listOf(0, 1, 3, 7, 15).map { "a 0+10 at ${it * 1_000}" }, sent)
        assertTrue("still there for later", File(folder.root, "a.webp").exists())
    }

    @Test
    fun `a server that keeps forgetting gets the whole photo at once`() = runTest {
        outbox { _, _, size, piece -> if (piece.size == size) PieceAnswer.Done else PieceAnswer.Have(0) }.add("a", photo(40_000))
        advanceTimeBy(20_000)
        assertEquals(listOf("a 0+16000", "a 0+16000", "a 0+16000", "a 0+40000"), sent.map { it.substringBefore(" at") })
    }

    @Test
    fun `one the server doesn't take is dropped`() = runTest {
        outbox { _, _, _, _ -> PieceAnswer.Refused }.add("a", photo(10))
        advanceTimeBy(5_000)
        assertEquals(1, sent.size)
        assertEquals(0, folder.root.listFiles()!!.size)
    }

    @Test
    fun `photos from before the app closed go too, the newest first and not after a day`() = runTest {
        waiting("old", ageMs = 25L * 60 * 60 * 1_000)
        waiting("before", ageMs = 60_000)
        waiting("last", ageMs = 1_000)
        outbox()
        advanceTimeBy(5_000)
        assertEquals(listOf("last", "before"), sent.map { it.substringBefore(" ") })
        assertEquals(0, folder.root.listFiles()!!.size)
    }

    @Test
    fun `the call for one piece, and what each answer means`() = runTest {
        val tokens = object : AccessTokenProvider {
            override suspend fun accessToken() = "tok"
            override suspend fun refreshAccessToken(rejectedToken: String): String? = null
        }
        var answer: Pair<Int, String>? = 200 to """{"have":3,"done":false}"""
        val engine = MockEngine { answer?.let { (status, body) -> respond(body, HttpStatusCode.fromValue(status)) } ?: throw IOException("gone") }
        val api = StreamPhotoApi(createAuthenticatedHttpClient(engine, tokens, listOf(ApiOrigin(REST))), REST, log = {})
        suspend fun piece() = api.piece("p1", 0, 9, byteArrayOf(1, 2, 3))

        assertEquals(PieceAnswer.Have(3), piece())
        val request = engine.requestHistory.single()
        assertEquals("PUT /api/stream-photos/p1?from=0&size=9", "${request.method.value} ${request.url.encodedPathAndQuery}")
        assertArrayEquals(byteArrayOf(1, 2, 3), request.body.toByteArray())
        for ((given, meaning) in listOf(
            (200 to """{"have":9,"done":true}""") to PieceAnswer.Done,
            (404 to "{}") to PieceAnswer.Refused,
            (409 to "{}") to PieceAnswer.Refused,
            (429 to "{}") to PieceAnswer.Later,
            (503 to "{}") to PieceAnswer.Later,
            (200 to "<html>") to PieceAnswer.Later,
            null to PieceAnswer.Later,
        )) {
            answer = given
            assertEquals("$given", meaning, piece())
        }
        val signedOut = StreamPhotoApi(createAuthenticatedHttpClient(engine, tokens, listOf(ApiOrigin(REST))), REST, log = {}, hasAccessToken = { false })
        val calls = engine.requestHistory.size
        assertEquals(PieceAnswer.Later, signedOut.piece("p1", 0, 9, byteArrayOf(1)))
        assertEquals("nothing is asked without a token", calls, engine.requestHistory.size)
    }

    private companion object {
        const val NOW = 1_798_000_000_000L
        const val REST = "http://localhost:8080"
    }
}
