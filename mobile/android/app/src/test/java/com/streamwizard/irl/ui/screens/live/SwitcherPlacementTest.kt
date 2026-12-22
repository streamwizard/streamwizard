package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-491: where the switcher line goes, from the live view's bounds (dp-like numbers, gap 8). */
class SwitcherPlacementTest {
    // 915 x 412: chat small on the left, links plate under it, mic meter bottom centre, rail right.
    private val rects = mapOf(
        SwitcherMark.COLUMN to Rect(16f, 180f, 382f, 396f),
        SwitcherMark.STATUS to Rect(0f, 0f, 220f, 124f),
        SwitcherMark.TOP_ROW to Rect(0f, 0f, 915f, 124f),
        SwitcherMark.RAIL to Rect(835f, 60f, 899f, 352f),
        SwitcherMark.MIC to Rect(330f, 348f, 590f, 396f),
    )

    @Test
    fun `parts fit title first, then the button, then the detail`() {
        val h = PartHeights(title = 20f, button = 48f, detail = 18f)
        assertEquals(PlateParts.NONE, fitParts(h, 39f, 10f, 6f))
        assertEquals(PlateParts(true, false, false), fitParts(h, 40f, 10f, 6f))
        assertEquals(PlateParts(true, false, true), fitParts(h, 70f, 10f, 6f))
        assertEquals(PlateParts(true, true, false), fitParts(h, 100f, 10f, 6f))
        assertEquals(PlateParts.ALL, fitParts(h, 118f, 10f, 6f))
        assertEquals(PlateParts(true, false, true), fitParts(h.copy(button = null), 118f, 10f, 6f))
    }

    @Test
    fun `above the chat runs up to the status plates`() {
        assertEquals(SwitcherSpot(16f, 172f, 300f, 48f), aboveChatSpot(rects, 8f, 300f))
        assertNull(aboveChatSpot(rects - SwitcherMark.STATUS, 8f, 300f))
    }

    @Test
    fun `beside the chat sits on the links plate's bottom, or above the mic meter in the way`() {
        val spots = besideChatSpots(rects, 915f, 8f, 300f, 160f)
        // Right of the column; the mic meter covers its bottom, so the lowest spot is above the meter.
        assertEquals(SwitcherSpot(390f, 340f, 300f, 208f), spots.first())
        val noMic = besideChatSpots(rects - SwitcherMark.MIC, 915f, 8f, 300f, 160f)
        assertEquals(SwitcherSpot(390f, 396f, 300f, 264f), noMic.first())
        // Kept left of the rail, and nothing when too narrow there.
        val wide = rects + (SwitcherMark.COLUMN to Rect(16f, 180f, 600f, 396f))
        assertEquals(219f, besideChatSpots(wide - SwitcherMark.MIC, 915f, 8f, 300f, 160f).first().width)
        assertTrue(besideChatSpots(rects + (SwitcherMark.COLUMN to Rect(16f, 180f, 700f, 396f)), 915f, 8f, 300f, 160f).isEmpty())
    }

    @Test
    fun `the choice is above when all fits, else the place that shows more`() {
        val all = PlateParts.ALL
        val title = PlateParts(true, false, false)
        assertEquals(SwitcherPlace.ABOVE_CHAT, choosePlace(all, all, 3))
        assertEquals(SwitcherPlace.BESIDE_CHAT, choosePlace(title, all, 3))
        assertEquals(SwitcherPlace.BESIDE_CHAT, choosePlace(PlateParts.NONE, title, 3))
        assertEquals(SwitcherPlace.ABOVE_CHAT, choosePlace(PlateParts(true, true, false), title, 3))
        assertNull(choosePlace(PlateParts.NONE, PlateParts.NONE, 3))
        assertNull(choosePlace(null, null, 1))
    }
}
