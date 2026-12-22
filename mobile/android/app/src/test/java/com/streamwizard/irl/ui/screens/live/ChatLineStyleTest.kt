package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-367: names in the chat stay readable on the dark scrim. */
class ChatLineStyleTest {

    @Test
    fun `dark name colours are lightened to luminance 0_45 and keep their hue`() {
        for (rgb in listOf(0x0000FF, 0x000080)) {
            val c = readableNameColor(rgb, Color.White)
            assertTrue("$rgb: ${c.luminance()}", c.luminance() >= MIN_NAME_LUMINANCE)
            assertTrue("$rgb stays blue: $c", c.blue > c.red && c.blue > c.green)
        }
        val red = readableNameColor(0x8B0000, Color.White)
        assertTrue(red.luminance() >= MIN_NAME_LUMINANCE)
        assertTrue("stays red: $red", red.red > red.green && red.red > red.blue)
        assertTrue(readableNameColor(0x000000, Color.White).luminance() >= MIN_NAME_LUMINANCE)
    }

    @Test
    fun `a light colour stays as it is, no colour is the fallback`() {
        assertEquals(Color(0xFFFFD700), readableNameColor(0xFFD700, Color.White))
        assertEquals(Color.Magenta, readableNameColor(null, Color.Magenta))
    }
}
