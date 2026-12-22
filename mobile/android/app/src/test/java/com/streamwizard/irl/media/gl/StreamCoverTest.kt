package com.streamwizard.irl.media.gl

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-379: what the GL stage draws as the stream frame while a cover is on. */
class StreamCoverTest {
    @Test
    fun `no cover draws the camera, whatever the card`() {
        assertEquals(CoverDraw.CAMERA, coverDraw(StreamCover.None, cardReady = false))
        assertEquals(CoverDraw.CAMERA, coverDraw(StreamCover.None, cardReady = true))
    }

    @Test
    fun `a cover never draws the camera, also before its card is latched`() {
        for (cover in listOf(StreamCover.Privacy, StreamCover.StartingSoon)) {
            assertEquals(CoverDraw.FILL, coverDraw(cover, cardReady = false))
            assertEquals(CoverDraw.CARD, coverDraw(cover, cardReady = true))
        }
    }

    @Test
    fun `the card is built once per cover, and not again every frame after it failed`() {
        assertTrue("first frame of a cover", coverCardBuild(StreamCover.Privacy, have = null, failedFor = null))
        assertFalse("has it already", coverCardBuild(StreamCover.Privacy, have = StreamCover.Privacy, failedFor = null))
        assertTrue("the other cover", coverCardBuild(StreamCover.StartingSoon, have = StreamCover.Privacy, failedFor = null))
        assertFalse("failed for this cover: plain fill, no rebuild", coverCardBuild(StreamCover.Privacy, have = null, failedFor = StreamCover.Privacy))
        assertTrue("another cover may try", coverCardBuild(StreamCover.StartingSoon, have = null, failedFor = StreamCover.Privacy))
        assertFalse("no cover, no card", coverCardBuild(StreamCover.None, have = null, failedFor = null))
    }

    @Test
    fun `the card's default background is not a black frame`() {
        val bg = CoverCardStyle().background
        val row = ByteBuffer.allocateDirect(4 * 8)
        repeat(8) { row.put((bg shr 16).toByte()).put((bg shr 8).toByte()).put(bg.toByte()).put(-1) }
        row.flip()
        assertFalse(isDarkFrame(row))
    }
}
