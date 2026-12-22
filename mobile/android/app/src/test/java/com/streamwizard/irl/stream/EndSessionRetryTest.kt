package com.streamwizard.irl.stream

import com.streamwizard.irl.net.EndSessionResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class EndSessionRetryTest {

    private val id = "00112233445566ff"
    private val logs = mutableListOf<String>()

    /** An end function that answers [results] in turn (then Ended) and counts calls. */
    private class FakeEnd(vararg results: EndSessionResult) {
        private val queue = ArrayDeque(results.toList())
        var calls = 0
        suspend fun end(@Suppress("UNUSED_PARAMETER") sessionId: String): EndSessionResult {
            calls++
            return queue.removeFirstOrNull() ?: EndSessionResult.Ended
        }
    }

    @Test
    fun `ends at once when the first call works`() = runTest {
        val f = FakeEnd()
        assertEquals(EndSessionResult.Ended, endSessionWithRetry(id, f::end))
        assertEquals(1, f.calls)
        assertEquals(0L, currentTime)
    }

    @Test
    fun `retries network and server errors until they go through`() = runTest {
        val f = FakeEnd(EndSessionResult.Retryable(), EndSessionResult.Retryable(503), EndSessionResult.Retryable(502))
        assertEquals(EndSessionResult.Ended, endSessionWithRetry(id, f::end, attempts = 10, retryDelayMs = 1_000))
        assertEquals(4, f.calls)
        assertEquals(3_000L, currentTime)
    }

    @Test
    fun `gives up after the last attempt without a final wait`() = runTest {
        val f = FakeEnd(*Array(5) { EndSessionResult.Retryable() })
        assertEquals(EndSessionResult.Retryable(), endSessionWithRetry(id, f::end, attempts = 3, retryDelayMs = 1_000))
        assertEquals(3, f.calls)
        assertEquals(2_000L, currentTime)
    }

    @Test
    fun `an auth failure is not retried and logged once`() = runTest {
        for (failure in listOf(EndSessionResult.AuthFailure(status = null), EndSessionResult.AuthFailure(401))) {
            logs.clear()
            val f = FakeEnd(failure, EndSessionResult.Ended)
            assertEquals(failure, endSessionWithRetry(id, f::end, attempts = 90, retryDelayMs = 10_000, log = { logs += it }))
            assertEquals(1, f.calls)
            assertEquals(1, logs.size)
            assertTrue(logs.single().contains("not retried"))
        }
        assertEquals(0L, currentTime)
    }

    @Test
    fun `an auth failure after some network errors stops there`() = runTest {
        val f = FakeEnd(EndSessionResult.Retryable(), EndSessionResult.AuthFailure(401), EndSessionResult.Ended)
        assertEquals(EndSessionResult.AuthFailure(401), endSessionWithRetry(id, f::end, attempts = 90, retryDelayMs = 1_000))
        assertEquals(2, f.calls)
    }

    @Test
    fun `another 4xx is not retried`() = runTest {
        val f = FakeEnd(EndSessionResult.Failed(403))
        assertEquals(EndSessionResult.Failed(403), endSessionWithRetry(id, f::end, attempts = 90, retryDelayMs = 1_000))
        assertEquals(1, f.calls)
    }

    @Test
    fun `a 429 waits out its Retry-After`() = runTest {
        val f = FakeEnd(EndSessionResult.Retryable(429, retryAfterSeconds = 120))
        assertEquals(EndSessionResult.Ended, endSessionWithRetry(id, f::end, attempts = 90, retryDelayMs = 10_000))
        assertEquals(2, f.calls)
        assertEquals(120_000L, currentTime)
    }

    @Test
    fun `the retry decision`() {
        assertNull(endRetryDelayMs(EndSessionResult.Ended, 10_000))
        assertNull(endRetryDelayMs(EndSessionResult.AuthFailure(null), 10_000))
        assertNull(endRetryDelayMs(EndSessionResult.AuthFailure(401), 10_000))
        assertNull(endRetryDelayMs(EndSessionResult.Failed(400), 10_000))
        assertEquals(10_000L, endRetryDelayMs(EndSessionResult.Retryable(), 10_000))
        assertEquals(10_000L, endRetryDelayMs(EndSessionResult.Retryable(429, retryAfterSeconds = 3), 10_000))
        assertEquals(60_000L, endRetryDelayMs(EndSessionResult.Retryable(429, retryAfterSeconds = 60), 10_000))
        assertEquals("capped", MAX_RETRY_AFTER_MS, endRetryDelayMs(EndSessionResult.Retryable(429, retryAfterSeconds = 3_221), 10_000))
    }
}
