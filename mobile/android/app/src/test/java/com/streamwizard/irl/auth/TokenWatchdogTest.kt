package com.streamwizard.irl.auth

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TokenWatchdogTest {

    private var checks = 0
    private val errors = mutableListOf<Throwable>()

    @Test
    fun `checks at once and then every interval until stopped`() = runTest {
        val w = TokenWatchdog(backgroundScope, check = { checks++ }, onError = { errors += it }, intervalMs = 60_000)
        w.start()
        runCurrent()
        assertEquals(1, checks)
        advanceTimeBy(59_999)
        assertEquals(1, checks)
        advanceTimeBy(2)
        assertEquals(2, checks)
        w.stop()
        assertFalse(w.isRunning)
        advanceTimeBy(300_000)
        assertEquals(2, checks)
    }

    @Test
    fun `start twice runs one loop`() = runTest {
        val w = TokenWatchdog(backgroundScope, check = { checks++ }, onError = { errors += it }, intervalMs = 60_000)
        w.start()
        w.start()
        runCurrent()
        advanceTimeBy(60_001)
        assertEquals(2, checks)
        assertTrue(w.isRunning)
        w.stop()
        w.start() // a new stream
        runCurrent()
        assertEquals(3, checks)
        w.stop()
    }

    @Test
    fun `a failing check is reported and the loop keeps going`() = runTest {
        val w = TokenWatchdog(
            backgroundScope,
            check = {
                checks++
                when (checks) {
                    1 -> throw IllegalStateException("boom")
                    2 -> throw CancellationException("stray, not ours")
                }
            },
            onError = { errors += it },
            intervalMs = 60_000,
        )
        w.start()
        runCurrent()
        advanceTimeBy(60_001)
        advanceTimeBy(60_000)
        assertEquals(3, checks)
        assertEquals(listOf("IllegalStateException", "CancellationException"), errors.map { it.javaClass.simpleName })
        assertTrue(w.isRunning)
        w.stop()
    }
}
