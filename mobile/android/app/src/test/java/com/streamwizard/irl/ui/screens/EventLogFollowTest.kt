package com.streamwizard.irl.ui.screens

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EventLogFollowTest {

    @Test
    fun `at the bottom keeps following however many lines arrived during the scroll`() {
        for (newLines in listOf(0, 1, 3)) {
            assertTrue("$newLines new", followsAfterScroll(lastVisible = 9, countAtStart = 10, countNow = 10 + newLines))
        }
    }

    @Test
    fun `one line short of the bottom still follows`() {
        assertTrue(followsAfterScroll(lastVisible = 8, countAtStart = 10, countNow = 13))
    }

    @Test
    fun `scrolled up stops following`() {
        assertFalse(followsAfterScroll(lastVisible = 5, countAtStart = 10, countNow = 10))
        assertFalse(followsAfterScroll(lastVisible = 5, countAtStart = 10, countNow = 13))
    }

    @Test
    fun `unknown start count uses the current count`() {
        assertTrue(followsAfterScroll(lastVisible = 12, countAtStart = Int.MAX_VALUE, countNow = 13))
        assertFalse(followsAfterScroll(lastVisible = 9, countAtStart = Int.MAX_VALUE, countNow = 13))
    }
}
