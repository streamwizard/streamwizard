package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-403: what a failed capture session tries next, as [Camera2VideoSource] steps through it. */
class SessionRetryTest {
    /** The retries a session goes through when every attempt fails; each step clears its own input. */
    private fun steps(useCase: Boolean, secondOutput: Boolean, physical: Boolean = false): List<SessionRetry> {
        var u = useCase
        var o = secondOutput
        var p = physical
        val out = mutableListOf<SessionRetry>()
        while (true) {
            val r = sessionRetry(stopping = false, useCaseSet = u, secondOutput = o, physical = p)
            out += r
            when (r) {
                SessionRetry.WITHOUT_PHYSICAL -> p = false
                SessionRetry.WITHOUT_USE_CASE -> u = false
                SessionRetry.WITHOUT_SECOND_OUTPUT -> o = false
                SessionRetry.NONE -> return out
            }
        }
    }

    @Test
    fun `SWIRL-475 - a refused physical camera goes first, then the usual steps`() {
        assertEquals(
            listOf(SessionRetry.WITHOUT_PHYSICAL, SessionRetry.WITHOUT_USE_CASE, SessionRetry.WITHOUT_SECOND_OUTPUT, SessionRetry.NONE),
            steps(useCase = true, secondOutput = true, physical = true),
        )
    }

    @Test
    fun `the use case goes first, the preview is kept`() {
        assertEquals(
            listOf(SessionRetry.WITHOUT_USE_CASE, SessionRetry.WITHOUT_SECOND_OUTPUT, SessionRetry.NONE),
            steps(useCase = true, secondOutput = true),
        )
    }

    @Test
    fun `without a use case - the second output, then the error`() {
        assertEquals(listOf(SessionRetry.WITHOUT_SECOND_OUTPUT, SessionRetry.NONE), steps(useCase = false, secondOutput = true))
        assertEquals(listOf(SessionRetry.WITHOUT_USE_CASE, SessionRetry.NONE), steps(useCase = true, secondOutput = false))
        assertEquals(listOf(SessionRetry.NONE), steps(useCase = false, secondOutput = false))
    }

    @Test
    fun `stopping - no retry`() {
        assertEquals(SessionRetry.NONE, sessionRetry(stopping = true, useCaseSet = true, secondOutput = true))
    }
}
