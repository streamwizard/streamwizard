package com.streamwizard.irl.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-62: a crashed overlay renderer is rebuilt at most three times a minute. */
class OverlayWebViewTest {

    @Test
    fun `three restarts in a minute, then none until the oldest is a minute old`() {
        val restarts = ArrayDeque<Long>()
        for (t in listOf(0L, 10_000L, 20_000L)) {
            assertTrue(restartAllowed(restarts, t))
            restarts.addLast(t)
        }
        assertFalse(restartAllowed(restarts, 59_999L))
        assertTrue(restartAllowed(restarts, RESTART_WINDOW_MS))
        assertEquals(2, restarts.size)
    }

    @Test
    fun `SWIRL-513 a page is drawn at a whole zoom near its shown size, 1 to 4`() {
        assertEquals(1, pageZoom(1920f, 1920)) // 1080p on the S24
        assertEquals(2, pageZoom(1440f, 800)) // 800 x 600, 1080 high
        assertEquals(3, pageZoom(1920f, 640))
        assertEquals(1, pageZoom(2560f, 1920)) // 1440p frame
        assertEquals(1, pageZoom(960f, 1920))
        assertEquals(1, pageZoom(0f, 0))
        assertEquals(2, pageZoom(1920f, 1280))
        assertEquals(2, pageZoom(1919f, 1280))
        assertEquals(4, pageZoom(1920f, 120))
    }
}
