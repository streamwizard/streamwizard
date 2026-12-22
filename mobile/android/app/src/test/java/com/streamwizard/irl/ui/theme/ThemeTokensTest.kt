package com.streamwizard.irl.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SWIRL-291. The dark theme must stay pixel-identical when the light one is added: every dark
 * colour is pinned to the value it had before (taken from main on 2026-12-02 by reflection).
 * The light theme gets contrast checks.
 */
class ThemeTokensTest {
    private val darkScheme = mapOf(
        "Background" to "ff0a0a0a00000000",
        "Error" to "ffff646700000000",
        "ErrorContainer" to "ff361a1b00000000",
        "InverseOnSurface" to "ff17171700000000",
        "InversePrimary" to "ff17171700000000",
        "InverseSurface" to "fffafafa00000000",
        "OnBackground" to "fffafafa00000000",
        "OnError" to "ff0a0a0a00000000",
        "OnErrorContainer" to "fffafafa00000000",
        "OnPrimary" to "ff17171700000000",
        "OnPrimaryContainer" to "fffafafa00000000",
        "OnSecondary" to "fffafafa00000000",
        "OnSecondaryContainer" to "fffafafa00000000",
        "OnSurface" to "fffafafa00000000",
        "OnSurfaceVariant" to "ffa1a1a100000000",
        "OnTertiary" to "ff0a0a0a00000000",
        "OnTertiaryContainer" to "ff9e7aff00000000",
        "Outline" to "ff73737300000000",
        "OutlineVariant" to "1affffff00000000",
        "Primary" to "ffe5e5e500000000",
        "PrimaryContainer" to "ff26262600000000",
        "Scrim" to "9e0a0a0a00000000",
        "Secondary" to "ff26262600000000",
        "SecondaryContainer" to "ff26262600000000",
        "Surface" to "ff0a0a0a00000000",
        "SurfaceBright" to "ff26262600000000",
        "SurfaceContainer" to "ff17171700000000",
        "SurfaceContainerHigh" to "ff17171700000000",
        "SurfaceContainerHighest" to "ff17171700000000",
        "SurfaceContainerLow" to "ff17171700000000",
        "SurfaceContainerLowest" to "ff0a0a0a00000000",
        "SurfaceDim" to "ff0a0a0a00000000",
        "SurfaceTint" to "0",
        "SurfaceVariant" to "ff26262600000000",
        "Tertiary" to "ff9e7aff00000000",
        "TertiaryContainer" to "ff26262600000000",
    )

    private val darkSw = mapOf(
        "ColorThree" to "ff9e7aff00000000",
        "MutedForeground" to "ffa1a1a100000000",
        "OnScrim" to "fffafafa00000000",
        "Scrim" to "bf0a0a0a00000000", // SWIRL-366: the live plates 62 % -> 75 %
        "StatusBad" to "ffff646700000000",
        "StatusGood" to "ff00d49200000000",
        "StatusWarn" to "ffffb90000000000",
        "TwitchPurple" to "ff9146ff00000000",
    )

    @Test
    fun `the dark colour scheme is unchanged`() {
        assertEquals(darkScheme, colorFields(swColorScheme(dark = true)))
    }

    @Test
    fun `the dark extra tokens are unchanged and the new ones do nothing in dark`() {
        val dark = swColors(dark = true)
        assertEquals(darkSw, colorFields(dark).filterKeys { it in darkSw })
        assertEquals(setOf("AccentText", "LogoTint"), colorFields(dark).keys - darkSw.keys)
        assertEquals(Color.Unspecified, dark.logoTint)
        assertEquals(dark.colorThree, dark.accentText)
        assertEquals(0.dp, dark.cardElevation)
    }

    /** The bug in the old light tokens: primary was the background, so Go live disappeared. */
    @Test
    fun `light text and buttons are readable`() {
        val s = swColorScheme(dark = false)
        val sw = swColors(dark = false)
        assertTrue(contrast(s.primary, s.background) >= 4.5)
        assertTrue(contrast(s.onPrimary, s.primary) >= 4.5)
        assertTrue(contrast(s.onBackground, s.background) >= 7.0)
        assertTrue(contrast(s.onSurface, s.surfaceContainer) >= 7.0)
        for (c in listOf(sw.mutedForeground, sw.statusGood, sw.statusWarn, sw.statusBad, s.error)) {
            assertTrue("$c on the background", contrast(c, s.background) >= 4.5)
            assertTrue("$c on a card", contrast(c, s.surfaceContainer) >= 4.5)
        }
        // The settings "Preview" tag: accent text on a 15% wizard-purple tint, on a card and on the background.
        for (under in listOf(s.surfaceContainer, s.background)) {
            assertTrue("preview tag", contrast(sw.accentText, sw.colorThree.copy(alpha = 0.15f).compositeOver(under)) >= 4.5)
        }
        assertTrue("outlined buttons and fields", contrast(s.outline, s.surfaceContainer) >= 3.0)
        assertTrue("a selected chip differs from the card", s.secondaryContainer != s.surfaceContainer)
        assertTrue("light cards lift with a shadow", sw.cardElevation > 0.dp)
        assertTrue("the white logo is tinted", sw.logoTint != Color.Unspecified)
    }

    private fun contrast(a: Color, b: Color): Double {
        val (hi, lo) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (hi + 0.05) / (lo + 0.05)
    }
}

/** Every Color property of [o] by name: Color is an inline class, so its getters return the packed long. */
internal fun colorFields(o: Any): Map<String, String> = o.javaClass.methods
    .filter { it.name.startsWith("get") && it.parameterCount == 0 && it.returnType == java.lang.Long.TYPE && it.name.contains('-') }
    .associate { it.name.substringBefore('-').removePrefix("get") to java.lang.Long.toHexString(it.invoke(o) as Long) }
    .toSortedMap()
