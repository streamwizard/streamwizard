package com.streamwizard.irl.ui.screens.live.canvas

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-515: the colour picker's maths, hex and words. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ColourPickerTest {
    @Test
    fun `HSV and ARGB round-trip`() {
        assertEquals(0xFFFF0000, Hsv(0f, 1f, 1f).argb)
        assertEquals(0xFF000000, Hsv(200f, 0.7f, 0f).argb)
        assertEquals(0xFFFFFFFF, Hsv(123f, 0f, 1f).argb)
        for (c in listOf(0xFF7F3FD6, 0xFF123456, 0xFFFAFAFA, 0xFF00FF00)) assertEquals(c, hsvOf(c).argb)
        val h = hsvOf(0xFF7F3FD6)
        assertEquals(266f, h.h, 1f)
        assertEquals(0.71f, h.s, 0.01f)
        assertEquals(0.84f, h.v, 0.01f)
    }

    @Test
    fun `hex formats as 6 upper-case digits and parses with or without the hash`() {
        assertEquals("#7F3FD6", hexOf(0xFF7F3FD6))
        assertEquals("#000000", hexOf(0xFF000000))
        assertEquals(0xFF7F3FD6, parseHex("#7F3FD6"))
        assertEquals(0xFF7F3FD6, parseHex(" 7f3fd6 "))
        assertEquals(0xFF7F3FD6, parseHex("ff7F3fd6"))
        assertEquals(0xFF7F3FD6, parseHex("#FF7F3FD6"))
        for (bad in listOf("", "#", "7F3FD", "7F3FD67", "7F3FD6AB", "807F3FD6", "FF7F3FD", "7G3FD6", "+7F3FD", "-7F3FD", "#7F 3FD")) assertNull(bad, parseHex(bad))
    }

    @Test
    fun `colours are named in words, with light, dark and the greys`() {
        assertEquals("Black", hueName(0xFF000000))
        assertEquals("Black", hueName(0xFF0A0A0A))
        assertEquals("White", hueName(0xFFFFFFFF))
        assertEquals("Light grey", hueName(0xFFC0C0C0))
        assertEquals("Grey", hueName(0xFF808080))
        assertEquals("Dark grey", hueName(0xFF404040))
        assertEquals("Purple", hueName(0xFF7F3FD6))
        assertEquals("Light purple", hueName(0xFFC8A8F0))
        assertEquals("Dark purple", hueName(0xFF3A1D60))
        assertEquals("Dark green", hueName(0xFF0F5F0F))
        assertEquals("Light pink", hueName(0xFFFFB0D8))
        assertEquals("Red", hueName(hueColour(0f)))
    }

    @Test
    fun `magenta, greyish and very dark dull colours have their own words`() {
        assertEquals("Magenta", hueName(hueColour(300f)))
        assertEquals("Magenta", hueName(0xFFD63FC0))
        assertEquals("Purple", hueName(hueColour(280f)))
        assertEquals("Pink", hueName(hueColour(330f)))
        assertEquals("Greyish blue", hueName(0xFF607080))
        assertEquals("Greyish green", hueName(0xFF6A8A6A))
        assertEquals("Light pink", hueName(0xFFFFC0E0))
        assertEquals("Black", hueName(0xFF202428))
        assertEquals("Dark blue", hueName(0xFF0A1A50))
    }

    @Test
    fun `a custom border is labelled by its full name`() {
        assertEquals("Light purple border", borderToolLabel(0xFFC8A8F0))
        assertEquals("Dark grey border", borderToolLabel(0xFF404040))
    }
}
