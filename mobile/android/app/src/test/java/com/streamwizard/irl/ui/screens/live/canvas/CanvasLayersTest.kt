package com.streamwizard.irl.ui.screens.live.canvas

import com.streamwizard.irl.media.gl.PIP_ID
import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPlacement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-515: the Layers list's moves and the rail's flyout anchors. Plain JVM. */
class CanvasLayersTest {
    private fun o(id: String) = Overlay(id, OverlayKind.CUSTOM, id, "https://o.example/$id", 1920, 1080, showOnPhone = true)

    // Bottom first, as drawn: the PiP under everything.
    private val drawn = listOf(o(PIP_ID), o("a"), o("b"), o("c"))

    @Test
    fun `neighbours - up and down one place, the top has no up, nothing goes under the PiP`() {
        assertEquals("c" to "a", layerNeighbours(drawn, "b"))
        assertEquals(null to "b", layerNeighbours(drawn, "c"))
        assertEquals("b" to null, layerNeighbours(drawn, "a"))
    }

    @Test
    fun `the PiP and an unknown item never move`() {
        assertEquals(null to null, layerNeighbours(drawn, PIP_ID))
        assertEquals(null to null, layerNeighbours(drawn, "gone"))
    }

    @Test
    fun `a move puts the item just above or below the other, hidden ones keep their place`() {
        // "h" is not in this layout: it sits between a and b in the one list.
        val list = listOf(o("a"), o("h"), o("b"), o("c"))
        assertEquals(listOf("h", "b", "a", "c"), list.movedNextTo("a", "b", above = true).map { it.id })
        assertEquals(listOf("a", "h", "c", "b"), list.movedNextTo("c", "b", above = false).map { it.id })
        assertEquals(list, list.movedNextTo("x", "b", above = true))
        assertEquals(list, list.movedNextTo("a", "x", above = true))
    }

    @Test
    fun `TalkBack nodes - a full-frame overlay never covers a small item or the PiP`() {
        val small = o("small").copy(placement = OverlayPlacement(scale = 0.3f))
        val pip = o(PIP_ID).copy(placement = OverlayPlacement(scale = 0.4f))
        assertEquals(listOf("full", PIP_ID, "small"), talkBackOrder(listOf(pip, small, o("full")), 16f / 9f).map { it.id })
        assertEquals(listOf("full", PIP_ID), talkBackOrder(listOf(o(PIP_ID), o("full")), 16f / 9f).map { it.id })
    }

    @Test
    fun `a flyout anchors on its button - near group from the near end, far group from the far end`() {
        val items = listOf(Flyout.LAYOUTS, Flyout.ADD, Flyout.LAYERS, Flyout.SETTINGS).map { RailItem(it.name, {}, it) }
        assertEquals(RailSlot(end = false, bottom = false, index = 1), railSlot(items, 2, end = false, Flyout.ADD))
        assertEquals(RailSlot(end = false, bottom = true, index = 1), railSlot(items, 2, end = false, Flyout.LAYERS))
        assertEquals(RailSlot(end = false, bottom = true, index = 0), railSlot(items, 2, end = false, Flyout.SETTINGS))
        assertNull(railSlot(items, 2, end = false, Flyout.CROP))
    }
}
