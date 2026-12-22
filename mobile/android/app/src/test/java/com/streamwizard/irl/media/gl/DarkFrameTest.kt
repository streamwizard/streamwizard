package com.streamwizard.irl.media.gl

import java.nio.ByteBuffer
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DarkFrameTest {
    private fun row(vararg rgba: Int): ByteBuffer = ByteBuffer.allocateDirect(rgba.size).apply { rgba.forEach { put(it.toByte()) }; flip() }

    @Test
    fun `black and near-black rows are dark, alpha does not count`() {
        assertTrue(isDarkFrame(row(0, 0, 0, 255, 0, 0, 0, 255)))
        assertTrue(isDarkFrame(row(19, 5, 19, 255)))
    }

    @Test
    fun `one pixel at or above the level in any colour is a picture`() {
        assertFalse(isDarkFrame(row(0, 0, 0, 255, 0, DARK_LEVEL, 0, 255)))
        assertFalse(isDarkFrame(row(0, 0, 200, 255)))
        // Bytes above 127 are read unsigned.
        assertFalse(isDarkFrame(row(0, 0, 0, 0, 255, 255, 255, 255)))
    }

    @Test
    fun `only the bytes up to the limit are read`() {
        val buf = row(0, 0, 0, 255, 255, 255, 255, 255)
        buf.limit(4)
        assertTrue(isDarkFrame(buf))
    }
}
