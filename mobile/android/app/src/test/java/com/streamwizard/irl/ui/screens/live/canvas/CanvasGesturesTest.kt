package com.streamwizard.irl.ui.screens.live.canvas

import com.streamwizard.irl.media.gl.PIP_ID
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.pipOverlay
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.visibleRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-515: what a touch on the canvas acts on. Plain JVM. */
class CanvasGesturesTest {
    private val aspect = 16f / 9f
    private val full = Overlay("full", OverlayKind.CUSTOM, "Full", "https://o.example/full", 1920, 1080, showOnPhone = true)
    private val small = Overlay("small", OverlayKind.CUSTOM, "Small", "https://o.example/small", 1920, 1080, showOnPhone = true, placement = OverlayPlacement(0.3f, 0.3f, 0.2f))

    @Test
    fun `a selected full-frame overlay does not take a drag on the PiP`() {
        // The gesture's order: the PiP last, it wins where it is.
        val pip = pipOverlay(PipLook(), aspect)
        val list = listOf(full, pip)
        val p = pip.placed
        assertEquals(PIP_ID, touchTarget(list, p.cx, p.cy, aspect, selected = "full")?.id)
        assertNull(keptSelected(list, p.cx, p.cy, aspect, "full", keep = false))
    }

    @Test
    fun `an item picked in Layers under a full-frame overlay takes the drag on it`() {
        val list = listOf(small, full)
        assertEquals("small", keptSelected(list, 0.3f, 0.3f, aspect, "small", keep = true)?.id)
        // Outside it the usual rule: the top one.
        assertNull(keptSelected(list, 0.8f, 0.8f, aspect, "small", keep = true))
        assertEquals("full", touchTarget(list, 0.8f, 0.8f, aspect, "small")?.id)
    }

    @Test
    fun `without the Layers pick a touch goes to the top item, on nothing to the selected one`() {
        val list = listOf(small, full)
        assertNull(keptSelected(list, 0.3f, 0.3f, aspect, "small", keep = false))
        assertEquals("full", touchTarget(list, 0.3f, 0.3f, aspect, "small")?.id)
        assertEquals("small", touchTarget(listOf(small), 0.9f, 0.9f, aspect, "small")?.id)
    }

    @Test
    fun `SWIRL-515 a corner of the selected overlay never takes a drag or tap from the PiP on top`() {
        val pip = pipOverlay(PipLook(), aspect)
        val list = listOf(full, pip)
        val r = visibleRect(pip, aspect)
        // On the PiP's outer corner, with a grab wide enough that it is in the full overlay's corner zone too.
        val px = r.right - 0.001f
        val py = r.bottom - 0.001f
        val gx = 1f - r.right + 0.01f
        val gy = 1f - r.bottom + 0.01f
        assertNotEquals(0, cornerAt(full, px, py, aspect, gx, gy))
        val plan = touchPlan(list, px, py, aspect, selected = "full", keep = false, cropping = null, grab = gx, grabH = gy)
        assertEquals(0, plan.corner)
        assertEquals(PIP_ID, plan.target?.id)
        assertEquals(PIP_ID, plan.downSelect?.id)
        assertEquals(PIP_ID, plan.tap?.id)
        // Picked in Layers: its corner wins over what is on top.
        val picked = touchPlan(list, px, py, aspect, selected = "full", keep = true, cropping = null, grab = gx, grabH = gy)
        assertEquals("full", picked.target?.id)
        assertNotEquals(0, picked.corner)
    }

    @Test
    fun `SWIRL-515 a corner of the selected item with nothing else there resizes it and keeps it selected`() {
        // small: 0.2 of the frame about (0.3, 0.3), visible 0.2..0.4 on both axes.
        val list = listOf(small)
        val plan = touchPlan(list, 0.41f, 0.41f, aspect, selected = "small", keep = false, cropping = null, grab = 0.02f, grabH = 0.02f)
        assertEquals(Edge.RIGHT or Edge.BOTTOM, plan.corner)
        assertEquals("small", plan.target?.id)
        assertNull(plan.downSelect)
        assertEquals("small", plan.tap?.id)
        // Its own middle: a move.
        assertEquals(0, touchPlan(list, 0.3f, 0.3f, aspect, "small", false, null, 0.02f, 0.02f).corner)
        // Cropping: the edges, never a corner resize.
        val crop = touchPlan(list, 0.4f, 0.4f, aspect, "small", false, cropping = "small", grab = 0.02f, grabH = 0.02f)
        assertEquals(0, crop.corner)
        assertEquals(Edge.RIGHT or Edge.BOTTOM, crop.edges)
    }
}
