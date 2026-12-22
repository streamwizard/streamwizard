package com.streamwizard.irl.overlay

import com.streamwizard.irl.media.gl.PipRect
import com.streamwizard.irl.media.gl.overlayFitRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-65: an overlay's place and size in the video frame. Plain JVM. */
class OverlayPlacementTest {
    private val eps = 1e-5f

    private fun overlay(id: String = "a", w: Int = 1920, h: Int = 1080, placement: OverlayPlacement? = null) =
        Overlay(id, OverlayKind.CUSTOM, "Overlay $id", "https://o.example/$id?token=secret", w, h, showOnPhone = true, placement = placement)

    private fun assertRect(expected: PipRect, actual: PipRect) {
        assertEquals(expected.left, actual.left, eps)
        assertEquals(expected.top, actual.top, eps)
        assertEquals(expected.right, actual.right, eps)
        assertEquals(expected.bottom, actual.bottom, eps)
    }

    @Test
    fun `no placement is the fitted, centred rect from before`() {
        for ((w, h) in listOf(1920 to 1080, 3840 to 1080, 1080 to 1080, 1080 to 1920)) {
            assertEquals(overlayFitRect(w, h, 16f / 9f), placementRect(overlay(w = w, h = h), 16f / 9f))
        }
    }

    @Test
    fun `the default placement is the fitted rect too`() {
        assertRect(overlayFitRect(1080, 1080, 16f / 9f), placementRect(overlay(w = 1080, h = 1080, placement = OverlayPlacement()), 16f / 9f))
    }

    @Test
    fun `scale and centre place the fitted rect, aspect kept`() {
        // A 16:9 page in a 16:9 frame at half size, in the top left quarter.
        assertRect(PipRect(0f, 0f, 0.5f, 0.5f), placementRect(overlay(placement = OverlayPlacement(0.25f, 0.25f, 0.5f)), 16f / 9f))
        // A square page: 9/16 of the width at full size; a quarter of that, centred at the right edge.
        val w = 9f / 16f * 0.25f
        assertRect(PipRect(1f - w / 2, 0.5f - 0.125f, 1f + w / 2, 0.5f + 0.125f), placementRect(overlay(w = 1080, h = 1080, placement = OverlayPlacement(1f, 0.5f, 0.25f)), 16f / 9f))
    }

    @Test
    fun `clamp keeps the scale in range and the centre on the frame`() {
        assertEquals(OverlayPlacement(0f, 1f, OverlayPlacement.MIN_SCALE), OverlayPlacement(-3f, 7f, 0.01f).clamped())
        assertEquals(OverlayPlacement(1f, 0f, 1f), OverlayPlacement(2f, -1f, 5f).clamped())
        assertEquals(OverlayPlacement(0.5f, 0.5f, 1f), OverlayPlacement(Float.NaN, Float.NaN, Float.NaN).clamped())
        // A saved value out of range is clamped when drawn too.
        assertRect(PipRect(0.5f, 0.5f, 1.5f, 1.5f), placementRect(overlay(placement = OverlayPlacement(9f, 9f, 9f)), 16f / 9f))
    }

    @Test
    fun `withPlacement sets and clears only the named overlay, clamped`() {
        val list = listOf(overlay("a"), overlay("b"))
        val placed = list.withPlacement("b", OverlayPlacement(0.2f, 0.3f, 3f))
        assertNull(placed[0].placement)
        assertEquals(OverlayPlacement(0.2f, 0.3f, 1f), placed[1].placement)
        assertEquals(list, placed.withPlacement("b", null))
        assertEquals(list, list.withPlacement("zzz", OverlayPlacement()))
    }

    @Test
    fun `placement round-trips, old JSON loads without it, toString has no url`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true,"inStream":true}]"""
        val list = OverlayPrefs.decode(old)
        assertNull(list.single().placement)
        val placed = list.withPlacement("a", OverlayPlacement(0.1f, 0.9f, 0.4f))
        assertEquals(placed, OverlayPrefs.decode(OverlayPrefs.encode(placed)))
        assertFalse(placed.single().toString().contains("o.example"))
    }

    @Test
    fun `SWIRL-513 crop cuts the page around its centre, clamp keeps some of it and the rest in range`() {
        // Full-frame page, the left half cut off, what is left centred on the frame: the page sits a quarter frame to the left.
        val o = overlay(placement = OverlayPlacement(0.5f, 0.5f, 1f, cropLeft = 0.5f))
        assertRect(PipRect(-0.25f, 0f, 0.75f, 1f), placementRect(o, 16f / 9f))
        assertRect(PipRect(0.25f, 0f, 0.75f, 1f), visibleRect(o, 16f / 9f))
        val c = OverlayPlacement(cropLeft = 0.7f, cropRight = 0.7f, cropTop = -1f, cropBottom = 2f, opacity = 0f, rotation = -90f).clamped()
        assertEquals(0.7f, c.cropLeft, eps)
        assertEquals(OverlayPlacement.MAX_CROP - 0.7f, c.cropRight, eps)
        assertEquals(0f, c.cropTop, eps)
        assertEquals(OverlayPlacement.MAX_CROP, c.cropBottom, eps)
        assertEquals(OverlayPlacement.MIN_OPACITY, c.opacity, eps)
        assertEquals(270f, c.rotation, eps)
        assertEquals(0f, OverlayPlacement(rotation = Float.POSITIVE_INFINITY).clamped().rotation, eps)
        assertEquals(30f, OverlayPlacement(rotation = 750f).clamped().rotation, eps)
        assertEquals(OverlayPlacement(), OverlayPlacement(opacity = Float.NaN, cropLeft = Float.NaN).clamped())
    }

    @Test
    fun `SWIRL-513 old placements load solid, upright and uncropped, new ones round-trip`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true,"placement":{"cx":0.2,"cy":0.3,"scale":0.4}}]"""
        assertEquals(OverlayPlacement(0.2f, 0.3f, 0.4f), OverlayPrefs.decode(old).single().placement)
        val edited = OverlayPrefs.decode(old).withPlacement("a", OverlayPlacement(0.2f, 0.3f, 0.4f, 0.1f, 0.2f, 0.3f, 0.05f, 0.5f, 45f))
        assertEquals(edited, OverlayPrefs.decode(OverlayPrefs.encode(edited)))
    }
}
