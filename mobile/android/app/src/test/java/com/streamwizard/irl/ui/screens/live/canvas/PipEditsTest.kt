package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.ui.geometry.Rect
import com.streamwizard.irl.media.gl.PipCorner
import com.streamwizard.irl.media.gl.PipCrop
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.media.gl.PipSize
import com.streamwizard.irl.media.gl.pipGeometry
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.visibleRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-514: every border colour has a name, a custom one too; the edit bar's words. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PipEditsTest {
    @Test
    fun `presets by name, anything else is Custom, none is None`() {
        assertEquals("None", borderName(null))
        for ((name, argb) in PIP_BORDER_COLOURS) assertEquals(name, borderName(argb))
        assertEquals("Custom", borderName(0xFF00FF00))
    }

    @Test
    fun `a custom colour is named by its hue`() {
        assertEquals("Red", hueName(0xFFFF0000))
        assertEquals("Green", hueName(0xFF00FF00))
        assertEquals("Blue", hueName(0xFF0000FF))
        assertEquals("Cyan", hueName(hueColour(190f)))
        assertEquals("Purple", hueName(0xFF9E7AFF))
        assertEquals("Red", hueName(hueColour(350f)))
    }

    @Test
    fun `the border tool names the colour, a custom one by its hue`() {
        assertEquals("No border", borderToolLabel(null))
        assertEquals("White border", borderToolLabel(0xFFFAFAFA))
        assertEquals("Cyan border", borderToolLabel(hueColour(190f)))
    }

    @Test
    fun `border width in a word`() {
        assertEquals("Thin", borderWidthName(PipLook.MIN_BORDER_WIDTH))
        assertEquals("Thin", borderWidthName(PipLook.DEFAULT_BORDER_WIDTH))
        assertEquals("Medium", borderWidthName(0.01f))
        assertEquals("Thick", borderWidthName(PipLook.MAX_BORDER_WIDTH))
    }

    @Test
    fun `opacity shows its value only when faded`() {
        assertEquals("Opacity", opacityLabel(OverlayPlacement()))
        assertEquals("Opacity 40%", opacityLabel(OverlayPlacement(opacity = 0.4f)))
    }

    @Test
    fun `SWIRL-515 the PiP rail - Crop, Opacity, Turn, Look, Swap cameras`() {
        val look = PipLook(shape = PipShape.CIRCLE, border = 0xFFFAFAFA)
        var swaps = 0
        val on = pipTools(look, false, {}, {}, {}, pipOn = true, frontBig = true, onSwap = { swaps++ }, aspect = 16f / 9f)
        assertEquals(listOf(Flyout.CROP, Flyout.OPACITY, Flyout.TURN, Flyout.LOOK, null), on.map { it.flyout })
        assertEquals("Circle, white border", on[3].state)
        val swap = on[4]
        assertEquals("Swap cameras", swap.name)
        assertEquals("Front camera big", swap.state)
        assertTrue(swap.enabled)
        swap.onClick()
        assertEquals(1, swaps)
        val off = pipTools(PipLook(), false, {}, {}, {}, pipOn = false, frontBig = false, onSwap = {}, aspect = 16f / 9f)[4]
        assertFalse(off.enabled)
        assertEquals("Back camera big", off.state)
        assertTrue(off.name.contains("on first"))
        assertEquals("Wide, sharp corners, no border", lookState(PipLook(shape = PipShape.SQUARE_CORNERS, border = null)))
    }

    @Test
    fun `SWIRL-515 the Look state says shape, corners and border`() {
        assertEquals("Square, corners 40%, black border", lookState(PipLook(shape = PipShape.ROUNDED_SQUARE, cornerRadius = 0.2f, border = 0xFF0A0A0A)))
        assertEquals("Wide, round corners, cyan border", lookState(PipLook(shape = PipShape.ROUNDED, cornerRadius = 0.5f, border = hueColour(190f))))
        assertEquals("Wide, corners 24%, no border", lookState(PipLook(shape = PipShape.ROUNDED)))
        assertEquals("Circle, no border", lookState(PipLook(shape = PipShape.CIRCLE, cornerRadius = 0.1f)))
    }

    @Test
    fun `SWIRL-515 corners in a word`() {
        assertEquals("Sharp", cornerWord(0f))
        assertEquals("Round", cornerWord(PipLook.MAX_RADIUS))
        assertEquals("24%", cornerWord(0.12f))
    }

    @Test
    fun `SWIRL-515 shape tiles keep the corners between Wide and Square, and bring them back after Circle`() {
        assertEquals(ShapeTile.WIDE, shapeTile(PipShape.SQUARE_CORNERS))
        assertEquals(ShapeTile.WIDE, shapeTile(PipShape.ROUNDED))
        assertEquals(ShapeTile.SQUARE, shapeTile(PipShape.ROUNDED_SQUARE))
        assertEquals(ShapeTile.CIRCLE, shapeTile(PipShape.CIRCLE))
        val wide = PipLook(shape = PipShape.ROUNDED, cornerRadius = 0.3f, border = 0xFF0A0A0A)
        val square = wide.withTile(ShapeTile.SQUARE)
        assertEquals(PipShape.ROUNDED_SQUARE, square.shape)
        assertEquals(0.3f, square.radius, 1e-6f)
        assertEquals(0xFF0A0A0AL, square.border)
        assertEquals(wide, wide.withTile(ShapeTile.WIDE))
        val circle = square.withTile(ShapeTile.CIRCLE)
        assertEquals(PipLook.MAX_RADIUS, circle.radius, 1e-6f)
        assertEquals(0.3f, circle.withTile(ShapeTile.WIDE).radius, 1e-6f)
        // Sharp wide corners stay sharp on the square; an old circle gets the usual round ones.
        assertEquals(0f, PipLook(shape = PipShape.SQUARE_CORNERS).withTile(ShapeTile.SQUARE).radius, 1e-6f)
        assertEquals(PipShape.ROUNDED.radius, PipLook(shape = PipShape.CIRCLE).withTile(ShapeTile.WIDE).radius, 1e-6f)
    }

    @Test
    fun `SWIRL-515 the PiP's Reset crop keeps the whole picture where it was`() {
        val aspect = 16f / 9f
        val look = PipLook()
        val o = pipOverlay(look, aspect)
        val cut = croppedBy(o, Edge.TOP, 0f, 0.05f, aspect)
        var saved: PipLook? = null
        val reset = pipTools(look.copy(placement = cut), true, {}, {}, { saved = it }, pipOn = true, frontBig = false, onSwap = {}, aspect = aspect)[1]
        assertEquals("Reset crop", reset.name)
        assertTrue(reset.enabled)
        reset.onClick()
        assertEquals(look.placement.cx, saved!!.placement.cx, 1e-5f)
        assertEquals(look.placement.cy, saved!!.placement.cy, 1e-5f)
        assertEquals(look.placement.scale, saved!!.placement.scale, 1e-5f)
    }

    @Test
    fun `SWIRL-514 cropping the right edge of a mirrored front picture cuts what shows on the right`() {
        val aspect = 16f / 9f
        val look = PipLook()
        val o = pipOverlay(look, aspect)
        val base = PipCrop(0f, 0f)
        // As the preview draws it: x and u of the left and right side of the strip.
        fun sides(p: OverlayPlacement) = pipGeometry(look.copy(placement = p), 1920, 1080, base, mirror = true).quad.let { q -> (q[0] to q[2]) to (q[4] to q[6]) }
        val (left, right) = sides(o.placed)
        val cut = croppedBy(o, Edge.RIGHT, -0.1f, 0f, aspect, mirrored = true)
        val (leftCut, rightCut) = sides(cut)
        // The left side stays where it is with the same picture; the right side moves in and loses its own part.
        assertEquals(left.first, leftCut.first, 1e-4f)
        assertEquals(left.second, leftCut.second, 1e-4f)
        assertEquals(right.first - 0.2f, rightCut.first, 1e-4f)
        assertTrue(rightCut.second > right.second + 0.1f)
        // Reset crop brings the whole picture back where it was.
        var saved: PipLook? = null
        pipTools(look.copy(placement = cut), true, {}, {}, { saved = it }, pipOn = true, frontBig = false, onSwap = {}, aspect = aspect, mirrored = true)[1].onClick()
        assertEquals(look.placement.cx, saved!!.placement.cx, 1e-5f)
        assertFalse(saved!!.placement.hasCrop)
    }

    @Test
    fun `SWIRL-515 the PiP's Reset position goes to the bottom right corner at its own size, all in the frame`() {
        val aspect = 16f / 9f
        val m = PipLayout.MARGIN
        val large = PipLook.of(PipCorner.TOP_LEFT, PipSize.LARGE)
        val home = large.placement.homed(pipHome(large, aspect))
        // As the old Large bottom-right; the PiP's page is whole pixels wide, so to a hair.
        val old = PipLook.of(PipCorner.BOTTOM_RIGHT, PipSize.LARGE).placement
        assertEquals(old.cx, home.cx, 1e-4f)
        assertEquals(old.cy, home.cy, 1e-4f)
        assertEquals(old.scale, home.scale, 1e-5f)
        val v = visibleRect(pipOverlay(large.copy(placement = home), aspect), aspect)
        assertEquals(1f - m, v.right, 1e-5f)
        assertEquals(1f - m, v.bottom, 1e-5f)
        assertTrue(v.left >= 0f && v.top >= 0f)
        // Turned and cropped: the box around what shows, as the canvas draws it, keeps the margin.
        val turned = large.copy(placement = large.placement.copy(rotation = 30f, cropTop = 0.2f))
        val t = turned.copy(placement = turned.placement.homed(pipHome(turned, aspect)))
        val b = itemBounds(pipOverlay(t, aspect), aspect, Rect(0f, 0f, aspect, 1f), 0f, 0f)
        assertEquals(1f - m, b.right / aspect, 1e-5f)
        assertEquals(1f - m, b.bottom, 1e-5f)
        assertTrue(b.left >= 0f && b.top >= 0f)
        assertEquals(large.placement.scale, t.placement.scale, 1e-5f)
        // An uncropped circle: its turn does not count, it sits the margin from the corner.
        val circle = PipLook(OverlayPlacement(0.3f, 0.3f, 0.4f, rotation = 45f), PipShape.CIRCLE)
        val c = visibleRect(pipOverlay(circle.copy(placement = circle.placement.homed(pipHome(circle, aspect))), aspect), aspect)
        assertEquals(1f - m, c.right, 1e-5f)
        assertEquals(1f - m, c.bottom, 1e-5f)
        // Too big to fit turned: clamped, so a second reset changes nothing.
        val big = PipLook(OverlayPlacement(0.5f, 0.5f, 1f, rotation = 60f))
        val bigHome = pipHome(big, aspect)
        assertEquals(bigHome, bigHome.clamped())
        val once = big.placement.homed(bigHome)
        assertEquals(once, once.homed(pipHome(big.copy(placement = once), aspect)))
    }
}
