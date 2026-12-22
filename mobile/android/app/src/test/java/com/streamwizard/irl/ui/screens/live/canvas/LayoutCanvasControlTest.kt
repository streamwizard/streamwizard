package com.streamwizard.irl.ui.screens.live.canvas

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayLayouts
import com.streamwizard.irl.overlay.OverlayPlacement
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayReloads
import com.streamwizard.irl.ui.screens.settings.OverlayEditor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-65: the canvas opens only when not live and keeps the stream overlays out of the preview while open. */
class LayoutCanvasControlTest {
    private var live = false
    private val previewFlags = mutableListOf<Boolean>()
    private val prefs = OverlayPrefs.inMemory(listOf(Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, showOnPhone = true)))
    private val control = LayoutCanvasControl(
        OverlayEditor(prefs, { emptyList() }, CoroutineScope(Dispatchers.Unconfined), "https://overlay.example", debug = false),
        OverlayLayouts.inMemory(prefs),
        prefs,
        isLive = { live },
        overlayInPreview = { previewFlags += it },
    )

    @Test
    fun `open takes the stream overlays out of the preview, close puts them back, once each`() {
        control.open()
        control.open()
        assertTrue(control.isOpen)
        control.cameraOn = false
        control.close()
        assertTrue(control.cameraOn)
        control.close()
        assertFalse(control.isOpen)
        assertEquals(listOf(false, true), previewFlags)
    }

    @Test
    fun `never while live`() {
        live = true
        control.open()
        assertFalse(control.isOpen)
        assertEquals(emptyList<Boolean>(), previewFlags)
    }

    @Test
    fun `place saves the placement, null resets it`() {
        control.place("a", OverlayPlacement(0.2f, 0.3f, 0.4f))
        assertEquals(OverlayPlacement(0.2f, 0.3f, 0.4f), prefs.state.value.single().placement)
        control.place("a", null)
        assertNull(prefs.state.value.single().placement)
    }

    @Test
    fun `SWIRL-513 the default placement saves as none, SWIRL-515 a Layers move reorders the one list`() {
        control.place("a", OverlayPlacement())
        assertNull(prefs.state.value.single().placement)
        prefs.update { it + Overlay("b", OverlayKind.CUSTOM, "B", "https://o.example/b", 1920, 1080) + Overlay("c", OverlayKind.CUSTOM, "C", "https://o.example/c", 1920, 1080) }
        control.moveNextTo("a", "c", above = true)
        assertEquals(listOf("b", "c", "a"), prefs.state.value.map { it.id })
        control.moveNextTo("c", "b", above = false)
        assertEquals(listOf("c", "b", "a"), prefs.state.value.map { it.id })
    }

    @Test
    fun `SWIRL-515 refresh bumps the reload tick only while open`() {
        val tick = OverlayReloads.tick.value
        control.refresh()
        assertEquals(tick, OverlayReloads.tick.value)
        control.open()
        control.refresh()
        assertEquals(tick + 1, OverlayReloads.tick.value)
        // Gone live before the canvas closed: no reload of the stream's pages.
        live = true
        control.refresh()
        assertEquals(tick + 1, OverlayReloads.tick.value)
    }
}
