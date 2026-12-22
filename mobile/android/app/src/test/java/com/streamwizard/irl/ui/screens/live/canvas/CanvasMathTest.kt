package com.streamwizard.irl.ui.screens.live.canvas

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.visibleRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-65: the layout canvas's hit test, drag and pinch, and snapping. Plain JVM. */
class CanvasMathTest {
    private val aspect = 16f / 9f
    private val eps = 1e-5f

    private fun overlay(id: String, placement: OverlayPlacement? = null) =
        Overlay(id, OverlayKind.CUSTOM, id, "https://o.example/$id", 1920, 1080, showOnPhone = true, placement = placement)

    @Test
    fun `the top overlay under the finger wins, nothing outside`() {
        val full = overlay("full")
        val small = overlay("small", OverlayPlacement(0.25f, 0.25f, 0.2f))
        assertEquals("small", overlayAt(listOf(full, small), 0.25f, 0.25f, aspect)?.id)
        assertEquals("full", overlayAt(listOf(small, full), 0.25f, 0.25f, aspect)?.id)
        assertEquals("full", overlayAt(listOf(full, small), 0.8f, 0.8f, aspect)?.id)
        assertNull(overlayAt(listOf(small), 0.8f, 0.8f, aspect))
    }

    @Test
    fun `a drag moves and a pinch scales, clamped`() {
        val p = OverlayPlacement(0.5f, 0.5f, 0.5f).movedBy(0.1f, -0.2f, 1.5f)
        assertEquals(0.6f, p.cx, eps)
        assertEquals(0.3f, p.cy, eps)
        assertEquals(0.75f, p.scale, eps)
        assertEquals(OverlayPlacement(1f, 0f, 1f), OverlayPlacement().movedBy(5f, -5f, 9f))
        assertEquals(OverlayPlacement.MIN_SCALE, OverlayPlacement().movedBy(0f, 0f, 0.001f).scale, eps)
    }

    @Test
    fun `near the centre lines it snaps to them and says so`() {
        val o = overlay("a")
        val s = snapPlacement(o, OverlayPlacement(0.51f, 0.49f, 0.3f), aspect, 0.02f, 0.02f)
        assertEquals(OverlayPlacement(0.5f, 0.5f, 0.3f), s.placement)
        assertTrue(s.centreX && s.centreY)
    }

    @Test
    fun `near an edge the overlay's edge snaps to the frame's, far away nothing changes`() {
        val o = overlay("a")
        // Scale 0.2 of a full-frame page: 0.1 each side.
        val edge = snapPlacement(o, OverlayPlacement(0.11f, 0.885f, 0.2f), aspect, 0.02f, 0.02f)
        assertEquals(0.1f, edge.placement.cx, eps)
        assertEquals(0.9f, edge.placement.cy, eps)
        assertFalse(edge.centreX || edge.centreY)
        val free = OverlayPlacement(0.3f, 0.7f, 0.2f)
        assertEquals(Snapped(free), snapPlacement(o, free, aspect, 0.02f, 0.02f))
    }

    @Test
    fun `SWIRL-513 the hit test follows the crop and the turn`() {
        // Full-frame 16:9 page at a quarter size in the middle, the right half cut off: shows 0.375..0.5.
        val cut = overlay("cut", OverlayPlacement(0.4375f, 0.5f, 0.25f, cropRight = 0.5f))
        assertEquals("cut", overlayAt(listOf(cut), 0.4f, 0.5f, aspect)?.id)
        assertNull(overlayAt(listOf(cut), 0.55f, 0.5f, aspect))
        // A wide thin strip, turned a quarter: now tall and thin.
        val strip = overlay("strip", OverlayPlacement(0.5f, 0.5f, 0.5f, cropTop = 0.45f, cropBottom = 0.45f, rotation = 90f))
        assertNull(overlayAt(listOf(strip), 0.65f, 0.5f, aspect))
        assertEquals("strip", overlayAt(listOf(strip), 0.5f, 0.2f, aspect)?.id)
    }

    @Test
    fun `SWIRL-513 a crop drag cuts the grabbed edge and the rest of a turned page stays put`() {
        val p = OverlayPlacement(0.5f, 0.5f, 0.5f, rotation = 90f)
        val o = overlay("a", p)
        // Turned a quarter: the page's left edge is at the top of the screen.
        val v = visibleRect(o, aspect)
        val (topX, topY) = 0.5f to 0.5f - (v.right - v.left) * aspect / 2f
        assertEquals(Edge.LEFT, edgesAt(o, topX, topY, aspect, 0.02f, 0.02f))
        assertEquals(0, edgesAt(o, 0.5f, 0.5f, aspect, 0.02f, 0.02f))
        // Dragging that edge down a tenth of the frame cuts the page's left side.
        val cut = croppedBy(o, Edge.LEFT, 0f, 0.1f, aspect)
        assertTrue(cut.cropLeft > 0f)
        assertEquals(0f, cut.cropRight, eps)
        // The bottom of the screen (the page's right edge) did not move.
        val before = visibleRect(o, aspect)
        val after = visibleRect(o.copy(placement = cut), aspect)
        assertEquals(p.cy + (before.right - before.left) * aspect / 2f, cut.cy + (after.right - after.left) * aspect / 2f, eps)
        assertEquals(0.5f, cut.cx, eps)
    }

    @Test
    fun `SWIRL-513 twist turns, the button steps quarters, snapping catches near quarters`() {
        assertEquals(30f, OverlayPlacement().movedBy(0f, 0f, 1f, 30f).rotation, eps)
        assertEquals(90f, OverlayPlacement(rotation = 30f).nextQuarter().rotation, eps)
        assertEquals(0f, OverlayPlacement(rotation = 270f).nextQuarter().rotation, eps)
        val o = overlay("a")
        assertEquals(90f, snapPlacement(o, OverlayPlacement(0.3f, 0.3f, 0.3f, rotation = 93f), aspect, 0f, 0f).placement.rotation, eps)
        assertEquals(80f, snapPlacement(o, OverlayPlacement(0.3f, 0.3f, 0.3f, rotation = 80f), aspect, 0f, 0f).placement.rotation, eps)
        // Turned a quarter, a 16:9 page at 0.2 is as wide as 0.2 of the frame's height: its edge snaps by the turned box.
        val turned = snapPlacement(o, OverlayPlacement(0.07f, 0.5f, 0.2f, rotation = 90f), aspect, 0.02f, 0f)
        assertEquals(0.2f / aspect / 2f, turned.placement.cx, eps)
    }

    @Test
    fun `SWIRL-513 review fixes - an edge stops at the opposite crop, the quarter step goes to the next quarter, small parts keep a middle`() {
        val o = overlay("a", OverlayPlacement(0.5f, 0.5f, 0.5f, cropRight = 0.5f))
        val cut = croppedBy(o, Edge.LEFT, 0.9f, 0f, aspect)
        assertEquals(0.5f, cut.cropRight, eps)
        assertEquals(OverlayPlacement.MAX_CROP - 0.5f, cut.cropLeft, eps)
        assertEquals(90f, OverlayPlacement(rotation = 46f).nextQuarter().rotation, eps)
        assertEquals(180f, OverlayPlacement(rotation = 89.8f).nextQuarter().rotation, eps)
        // Visible part 0.125 wide; a grab of 0.1 would cover it all: the middle stays a move.
        val small = overlay("s", OverlayPlacement(0.5f, 0.5f, 0.25f, cropRight = 0.5f))
        assertEquals(0, edgesAt(small, 0.5f, 0.5f, aspect, 0.1f, 0.1f))
        assertEquals(Edge.RIGHT, edgesAt(small, 0.56f, 0.5f, aspect, 0.1f, 0.1f))
    }

    @Test
    fun `SWIRL-515 a corner is found on the visible part, turn taken off, not the middle of an edge`() {
        // Half the frame, centred: visible 0.25..0.75 on both axes.
        val o = overlay("a", OverlayPlacement(0.5f, 0.5f, 0.5f))
        assertEquals(Edge.LEFT or Edge.TOP, cornerAt(o, 0.25f, 0.25f, aspect, 0.02f, 0.02f))
        assertEquals(Edge.RIGHT or Edge.BOTTOM, cornerAt(o, 0.76f, 0.74f, aspect, 0.02f, 0.02f))
        assertEquals(0, cornerAt(o, 0.5f, 0.25f, aspect, 0.02f, 0.02f))
        assertEquals(0, cornerAt(o, 0.5f, 0.5f, aspect, 0.02f, 0.02f))
        // A quarter turn: the corners are where the turned box has them, no longer at the upright ones.
        val turned = overlay("t", OverlayPlacement(0.5f, 0.5f, 0.5f, rotation = 90f))
        val hx = 0.25f / aspect
        val hy = 0.25f * aspect
        assertEquals(Edge.RIGHT or Edge.TOP, cornerAt(turned, 0.5f + hx, 0.5f + hy, aspect, 0.02f, 0.02f))
        assertEquals(0, cornerAt(turned, 0.75f, 0.75f, aspect, 0.02f, 0.02f))
    }

    @Test
    fun `SWIRL-515 a corner drag scales about the centre by the finger's distance, clamped`() {
        val p = OverlayPlacement(0.5f, 0.5f, 0.5f)
        val grown = resizedByCorner(p, 0.75f, 0.75f, 0.875f, 0.875f, aspect, 0.02f)
        assertEquals(0.75f, grown.scale, eps)
        assertEquals(0.5f, grown.cx, eps)
        assertEquals(0.5f, grown.cy, eps)
        assertEquals(0.25f, resizedByCorner(p, 0.75f, 0.75f, 0.625f, 0.625f, aspect, 0f).scale, eps)
        assertEquals(1f, resizedByCorner(p, 0.75f, 0.75f, 2f, 2f, aspect, 0f).scale, eps)
        assertEquals(OverlayPlacement.MIN_SCALE, resizedByCorner(p, 0.75f, 0.75f, 0.5f, 0.5f, aspect, 0f).scale, eps)
        // Turned: the same distance rule, the turn and the crop stay.
        val t = OverlayPlacement(0.5f, 0.5f, 0.5f, cropLeft = 0.1f, rotation = 90f)
        val hx = 0.25f / aspect
        val hy = 0.25f * aspect
        val half = resizedByCorner(t, 0.5f + hx, 0.5f + hy, 0.5f + hx / 2, 0.5f + hy / 2, aspect, 0.02f)
        assertEquals(0.25f, half.scale, eps)
        assertEquals(90f, half.rotation, eps)
        assertEquals(0.1f, half.cropLeft, eps)
    }

    @Test
    fun `SWIRL-515 review - a tiny part has no corners, a start close to the centre does not jump`() {
        // Scale 0.05 is clamped to 0.1: visible 0.45..0.55, under three grabs of 0.04.
        val tiny = overlay("t", OverlayPlacement(0.5f, 0.5f, 0.05f))
        assertEquals(0, cornerAt(tiny, 0.55f, 0.55f, aspect, 0.04f, 0.04f))
        assertEquals(Edge.RIGHT or Edge.BOTTOM, cornerAt(tiny, 0.55f, 0.55f, aspect, 0.01f, 0.01f))
        val p = OverlayPlacement(0.5f, 0.5f, 0.5f)
        // Starts 0.01 from the centre, floored to 0.1: the first move keeps the size, a move 0.05 out adds half.
        assertEquals(0.5f, resizedByCorner(p, 0.5f, 0.51f, 0.5f, 0.51f, aspect, 0.1f).scale, eps)
        assertEquals(0.75f, resizedByCorner(p, 0.5f, 0.51f, 0.5f, 0.56f, aspect, 0.1f).scale, eps)
    }

    @Test
    fun `SWIRL-515 crop then Reset crop puts the whole page back where it was, turned too`() {
        for (turn in listOf(0f, 30f, 90f)) {
            val p = OverlayPlacement(0.6f, 0.55f, 0.4f, rotation = turn)
            val o = overlay("a", p)
            // Two corners dragged inwards (the turn decides which page edges that cuts): the centre moved with the cut.
            val once = croppedBy(o, Edge.TOP or Edge.LEFT, 0.05f, 0.08f, aspect)
            val cut = croppedBy(o.copy(placement = once), Edge.BOTTOM or Edge.RIGHT, -0.02f, -0.03f, aspect)
            assertTrue(cut.hasCrop && (cut.cy != p.cy || cut.cx != p.cx))
            val back = uncropped(o.copy(placement = cut), aspect)
            assertFalse(back.hasCrop)
            assertEquals(p.cx, back.cx, eps)
            assertEquals(p.cy, back.cy, eps)
            val before = visibleRect(o, aspect)
            val after = visibleRect(o.copy(placement = back), aspect)
            assertEquals(before.left, after.left, eps)
            assertEquals(before.top, after.top, eps)
            assertEquals(before.right, after.right, eps)
            assertEquals(before.bottom, after.bottom, eps)
        }
    }

    @Test
    fun `SWIRL-515 Reset position moves to home and keeps size, crop and turn`() {
        val p = OverlayPlacement(0.2f, 0.8f, 0.3f, cropTop = 0.2f, rotation = 45f, opacity = 0.5f)
        val back = p.homed(OverlayPlacement())
        assertEquals(p.copy(cx = 0.5f, cy = 0.5f), back)
        assertEquals(back, back.homed(OverlayPlacement()))
    }

    @Test
    fun `SWIRL-515 Reset crop at a clamped centre - the page comes back shifted by what the clamp took`() {
        val p = OverlayPlacement(0.02f, 0.5f, 0.4f)
        val o = overlay("a", p)
        // The right edge in by a tenth: the visible centre would go left of the frame, it stops at 0.
        val cut = croppedBy(o, Edge.RIGHT, -0.1f, 0f, aspect)
        assertEquals(0f, cut.cx, eps)
        val page = visibleRect(o, aspect)
        val back = uncropped(o.copy(placement = cut), aspect)
        // The page's centre: the clamped centre plus half the cut, right of where it was.
        assertEquals((page.right - page.left) * cut.cropRight / 2f, back.cx, eps)
        assertTrue(back.cx > p.cx)
    }
}
