package com.streamwizard.irl.chat

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-367: the chat UI takes new lines at most every 200 ms. */
class ChatBatchTest {

    @Test
    fun `the first value comes at once`() = runTest {
        val times = mutableListOf<Long>()
        flow { emit(1); delay(1_000) }.batched().onEach { times += currentTime }.toList()
        assertEquals(listOf(0L), times)
    }

    @Test
    fun `a burst of 50 within 200 ms gives at most 2 values, the last one included`() = runTest {
        val got = flow { repeat(50) { emit(it); delay(3) } }.batched().toList()
        assertTrue("got $got", got.size <= 2)
        assertEquals(0, got.first())
        assertEquals(49, got.last())
    }

    @Test
    fun `values further apart than the period all come through`() = runTest {
        val got = flow { repeat(3) { emit(it); delay(CHAT_UI_BATCH_MS + 50) } }.batched().toList()
        assertEquals(listOf(0, 1, 2), got)
    }
}
