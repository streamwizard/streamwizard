package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.visibleRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-515: the canvas frame with room for the rails, where a rail button sits, when the rails split. Plain JVM. */
class CanvasFrameTest {
    private val eps = 0.01f

    @Test
    fun `S24 landscape at 16 by 9 - no shrink, rails left and right`() {
        val f = fitFrame(832f, 384f, 16f / 9f, 64f)
        assertTrue(f.railsVertical)
        assertEquals(384f, f.height, eps)
        assertEquals(682.67f, f.width, eps)
        assertTrue((832f - f.width) / 2 >= 64f)
    }

    @Test
    fun `16 by 10 tablet - the frame shrinks so each side keeps the rail room`() {
        val f = fitFrame(1280f, 800f, 16f / 9f, 64f)
        assertTrue(f.railsVertical)
        assertEquals(1152f, f.width, eps)
        assertEquals(648f, f.height, eps)
        assertEquals(64f, (1280f - f.width) / 2, eps)
    }

    @Test
    fun `portrait with a 16 by 9 frame - bars top and bottom`() {
        val f = fitFrame(384f, 832f, 16f / 9f, 64f)
        assertFalse(f.railsVertical)
        assertEquals(384f, f.width, eps)
        assertEquals(216f, f.height, eps)
        assertTrue((832f - f.height) / 2 >= 64f)
    }

    @Test
    fun `a 9 by 16 frame in landscape - rails left and right, full height`() {
        val f = fitFrame(832f, 384f, 9f / 16f, 64f)
        assertTrue(f.railsVertical)
        assertEquals(384f, f.height, eps)
        assertEquals(216f, f.width, eps)
    }

    @Test
    fun `a portrait 9 by 16 frame keeps the bar room top and bottom`() {
        val f = fitFrame(384f, 832f, 9f / 16f, 64f)
        assertFalse(f.railsVertical)
        assertEquals(384f, f.width, eps)
        assertEquals(682.67f, f.height, eps)
        assertTrue((832f - f.height) / 2 >= 64f)
    }

    @Test
    fun `rail slots - near group from the near end, far group from the far end`() {
        // The S24's 384 dp rail, with the real button size, gap and padding.
        assertEquals(32f, RailSlot(end = false, bottom = false, index = 0).centre(384f), eps)
        assertEquals(144f, RailSlot(end = false, bottom = false, index = 2).centre(384f), eps)
        assertEquals(352f, RailSlot(end = true, bottom = true, index = 0).centre(384f), eps)
        assertEquals(240f, RailSlot(end = true, bottom = true, index = 2).centre(384f), eps)
    }

    @Test
    fun `three and three fit the S24 with a free middle, a short window gets one group`() {
        assertTrue(railFits(384f, 3, 3))
        assertTrue(railFits(384f, 2, 2))
        // A 360 dp landscape phone or a split screen: the right rail falls back, the left still fits.
        assertFalse(railFits(360f, 3, 3))
        assertTrue(railFits(360f, 2, 2))
        assertFalse(railFits(200f, 2, 2))
        assertTrue(railFits(384f, 1, 0))
    }

    // SWIRL-515 panel placement on the S24 in landscape: 832 x 384, the 683 x 384 frame between 74.67 dp gutters, the
    // panels in the room between the rails' buttons. Opacity's button at y 144, Look's at y 296 (right rail, three and three).
    private val gutter = 74.67f
    private val room = railRoom(832f, 384f, gutter, vertical = true)
    private val frame = Rect(gutter, 0f, gutter + 682.67f, 384f)
    private val opacityButton = railButton(RailSlot(end = true, bottom = false, index = 2), 832f, 384f, gutter, vertical = true)
    private val lookButton = railButton(RailSlot(end = true, bottom = true, index = 1), 832f, 384f, gutter, vertical = true)

    /** [look]'s PiP as a panel keeps off it: grown by the corner grab and, at the top, the name plate. */
    private fun pip(look: PipLook = PipLook(), quarters: Boolean = false) = itemBounds(pipOverlay(look, 16f / 9f), 16f / 9f, frame, 24f, 26f, quarters)

    private fun assertRect(l: Float, t: Float, r: Float, b: Float, actual: Rect) {
        assertEquals("left", l, actual.left, eps)
        assertEquals("top", t, actual.top, eps)
        assertEquals("right", r, actual.right, eps)
        assertEquals("bottom", b, actual.bottom, eps)
    }

    @Test
    fun `the room, the buttons and the PiP's bounds on the S24`() {
        assertRect(61.33f, 0f, 770.67f, 384f, room)
        assertEquals(Offset(794.67f, 144f).x, opacityButton.x, eps)
        assertEquals(144f, opacityButton.y, eps)
        assertEquals(296f, lookButton.y, eps)
        // The default PiP (x 511.6..736.9, y 245.8..372.5) grown by 24, and 26 more at the top.
        val p = pip()
        assertEquals(gutter + 0.64f * 682.67f - 24f, p.left, 0.05f)
        assertEquals(0.64f * 384f - 50f, p.top, 0.05f)
        assertEquals(0.97f * 384f + 24f, p.bottom, 0.05f)
    }

    /** The PiP at the bottom left: the default one mirrored. */
    private val bottomLeft = PipLook(OverlayPlacement(0.195f, 0.805f, 0.33f))

    @Test
    fun `PiP bottom right - a full-height drawer at the frame's left side, full width`() {
        val p = pip()
        val r = panelDock(room, p, 240f)
        assertRect(69.33f, 8f, 309.33f, 376f, r)
        assertFalse(r.overlaps(p))
    }

    @Test
    fun `PiP bottom left - the drawer at the right side, next to the tool rail`() {
        val p = pip(bottomLeft)
        val r = panelDock(room, p, 240f)
        assertRect(522.67f, 8f, 762.67f, 376f, r)
        assertFalse(r.overlaps(p))
    }

    @Test
    fun `item in the middle with room both sides - the right side`() {
        assertRect(522.67f, 8f, 762.67f, 376f, panelDock(room, Rect(330f, 96f, 450f, 288f), 240f))
        // Only the left fits: the left.
        assertRect(69.33f, 8f, 309.33f, 376f, panelDock(room, Rect(380f, 96f, 600f, 288f), 240f))
    }

    @Test
    fun `no side has the full width - full size anyway, on the side with more room, over the item`() {
        // 184 dp left, none right: the left, 240 wide.
        val big = Rect(261.33f, 0f, 770f, 384f)
        val r = panelDock(room, big, 240f)
        assertRect(69.33f, 8f, 309.33f, 376f, r)
        assertTrue(r.overlaps(big))
        assertRect(69.33f, 8f, 309.33f, 376f, panelDock(room, Rect(100f, 0f, 770f, 384f), 240f))
        assertRect(522.67f, 8f, 762.67f, 376f, panelDock(room, Rect(60f, 0f, 700f, 384f), 240f))
        // A full-width lower third: no room either side, the right (the tie-break), full height.
        assertRect(522.67f, 8f, 762.67f, 376f, panelDock(room, Rect(61.33f, 280f, 770.67f, 384f), 240f))
    }

    @Test
    fun `a big item dragged a few dp across the centre - the panel over it stays`() {
        val panel = panelKeep(null, room, Rect(100f, 0f, 770f, 384f), 240f)
        assertRect(69.33f, 8f, 309.33f, 376f, panel)
        // Afresh it would go right, still over it, so it stays.
        assertEquals(panel, panelKeep(panel, room, Rect(40f, 0f, 710f, 384f), 240f))
    }

    @Test
    fun `the item dragged onto the panel with room on the other side - it moves there, full size, once`() {
        val panel = panelKeep(null, room, pip(), 240f)
        val item = Rect(256.33f, 0f, 500f, 384f)
        val r = panelKeep(panel, room, item, 240f)
        assertRect(522.67f, 8f, 762.67f, 376f, r)
        assertFalse(r.overlaps(item))
        assertEquals(r, panelKeep(r, room, Rect(200f, 0f, 450f, 384f), 240f))
    }

    @Test
    fun `no item - next to its rail button, at most the room's height`() {
        val leftButton = railButton(RailSlot(end = false, bottom = false, index = 0), 832f, 384f, gutter, vertical = true)
        assertRect(69.33f, 8f, 369.33f, 208f, panelBeside(room, Size(300f, 200f), leftButton))
        assertRect(69.33f, 8f, 369.33f, 376f, panelBeside(room, Size(300f, 600f), leftButton))
    }

    @Test
    fun `portrait - the drawer docks left or right within the room between the bars`() {
        // 384 x 832: a 384 x 216 frame between 308 dp bars; the room runs out to the bars' buttons.
        val bar = 308f
        val room = railRoom(384f, 832f, bar, vertical = false)
        assertRect(0f, 178f, 384f, 654f, room)
        val p = itemBounds(pipOverlay(PipLook(), 16f / 9f), 16f / 9f, Rect(0f, bar, 384f, bar + 216f), 24f, 26f)
        val r = panelDock(room, p, 240f)
        // The left side leaves about 206 dp, the right none: the left, full size, over the PiP's edge.
        assertRect(8f, 186f, 248f, 646f, r)
    }

    @Test
    fun `an item off the room leaves the panel inside it`() {
        val r = panelDock(room, Rect(-300f, 0f, -100f, 100f), 240f)
        assertTrue(r.left >= 69.33f && r.right <= 762.67f + eps)
    }

    @Test
    fun `an edit that keeps the item clear never moves the panel`() {
        val look = panelKeep(null, room, pip(), 240f)
        assertEquals(panelDock(room, pip(), 240f), look)
        // Wide to Square: the item gets narrower; the panel stays.
        assertEquals(look, panelKeep(look, room, pip(PipLook(shape = PipShape.ROUNDED_SQUARE)), 240f))
        // A shrunk panel stays shrunk while the item keeps clear, though there is room again now.
        val narrow = panelDock(room, Rect(261.33f, 0f, 770f, 384f), 240f)
        assertEquals(narrow, panelKeep(narrow, room, pip(), 240f))
    }

    @Test
    fun `Turn 90 degrees - the Turn panel already keeps off the next quarter, so it stays`() {
        val panel = panelKeep(null, room, pip(quarters = true), 240f)
        val turned = PipLook(OverlayPlacement(0.805f, 0.805f, 0.33f, rotation = 90f))
        assertEquals(panel, panelKeep(panel, room, pip(turned, quarters = true), 240f))
        assertFalse(panel.overlaps(pip(turned)))
    }

    @Test
    fun `the item dragged onto the panel - the panel flips to the other side`() {
        val panel = panelKeep(null, room, pip(), 240f)
        val dragged = pip(bottomLeft)
        assertTrue(panel.overlaps(dragged))
        val r = panelKeep(panel, room, dragged, 240f)
        assertRect(522.67f, 8f, 762.67f, 376f, r)
        assertFalse(r.overlaps(dragged))
    }

    @Test
    fun `a new room - the panel docks afresh`() {
        val panel = panelKeep(null, room, pip(), 240f)
        val smaller = Rect(61.33f, 0f, 770.67f, 300f)
        assertEquals(292f, panelKeep(panel, smaller, pip(), 240f).bottom, eps)
    }

    @Test
    fun `one turn centre - a cropped, turned item turns about its placement centre, as the stage and the hit test do`() {
        val placement = OverlayPlacement(0.3f, 0.4f, 0.5f, cropLeft = 0.2f, cropTop = 0.1f, cropRight = 0.05f, rotation = 30f)
        val o = pipOverlay(PipLook(placement), 16f / 9f)
        val v = visibleRect(o, 16f / 9f)
        // The outline and the placeholder turn the visible box about its own centre: the same point.
        assertEquals(0.3f, (v.left + v.right) / 2, 1e-4f)
        assertEquals(0.4f, (v.top + v.bottom) / 2, 1e-4f)
        val b = itemBounds(o, 16f / 9f, frame, 0f, 0f)
        assertEquals(frame.left + 0.3f * frame.width, b.center.x, eps)
        assertEquals(0.4f * frame.height, b.center.y, eps)
        val w = (v.right - v.left) * frame.width
        val h = (v.bottom - v.top) * frame.height
        assertEquals(w * 0.86603f + h * 0.5f, b.width, eps)
        // The hit test agrees: the visible part's turned top left corner unturns to the unturned one.
        val (dx, dy) = turn((v.left - 0.3f) * 16f / 9f, v.top - 0.4f, 30f)
        val (ux, uy) = unturned(o, 0.3f + dx / (16f / 9f), 0.4f + dy, 16f / 9f)
        assertEquals(v.left, ux, 1e-4f)
        assertEquals(v.top, uy, 1e-4f)
    }

    @Test
    fun `a turned item covers its turned bounds`() {
        assertRect(80f, 40f, 120f, 60f, turnedBounds(100f, 50f, 40f, 20f, 0f))
        assertRect(90f, 30f, 110f, 70f, turnedBounds(100f, 50f, 40f, 20f, 90f))
        assertEquals(60f * 0.70711f, turnedBounds(100f, 50f, 40f, 20f, 45f).width, eps)
    }
}
