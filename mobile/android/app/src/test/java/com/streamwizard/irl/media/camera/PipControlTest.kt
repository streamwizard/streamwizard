package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.gl.PipCorner
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.media.gl.PipSize
import com.streamwizard.irl.overlay.OverlayPlacement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-347: the PiP switch, swap and heat (off at CRITICAL) reach the pipeline as designed. */
class PipControlTest {
    private class Store(var saved: PipSettings = PipSettings()) : PipSettingsStore {
        override fun load() = saved

        override fun save(settings: PipSettings) {
            saved = settings
        }
    }

    private class Port : PipPort {
        val calls = mutableListOf<String>()

        override fun prepareMain(pair: PipPair) {
            calls += "main ${pair.backId}"
        }

        override fun applyPip(on: Boolean) {
            calls += "pip $on"
        }

        override fun applyLayout(layout: PipLayout) {
            calls += "layout $layout"
        }
    }

    private val pair = PipPair("0", "1")
    private val store = Store()
    private val port = Port()

    private fun control(a: PipAvailability = PipAvailability(pair, null)) =
        PipControl(store, Runnable::run, { a }).also { it.port = port }

    @Test
    fun `on saves, moves the main camera to the back, then starts PiP`() {
        val c = control()
        c.setEnabled(true)
        assertTrue(store.saved.enabled)
        assertEquals(listOf("main 0", "pip true"), port.calls)
        assertEquals(pair, c.wanted)
        c.setEnabled(false)
        assertEquals("pip false", port.calls.last())
        assertNull(c.wanted)
    }

    @Test
    fun `without a pair the switch stays off with the reason`() {
        val c = control(PipAvailability(null, PipAvailability.NO_PAIR))
        c.setEnabled(true)
        assertFalse(c.state.value.on)
        assertFalse(store.saved.enabled)
        assertEquals(PipAvailability.NO_PAIR, c.state.value.message)
        assertTrue(port.calls.isEmpty())
    }

    @Test
    fun `swap and look save and go to the stage at once`() {
        val c = control()
        c.swap()
        val look = PipLook.of(PipCorner.TOP_LEFT, PipSize.SMALL)
        c.setLook(look)
        assertTrue(store.saved.frontBig)
        assertEquals(look, store.saved.look)
        assertEquals("layout ${PipLayout(look, frontBig = true)}", port.calls.last())
        c.swap()
        assertFalse(c.state.value.settings.frontBig)
    }

    @Test
    fun `a look while a finger moves it reaches the stage but is not saved (SWIRL-514)`() {
        val c = control()
        val moving = PipLook(shape = PipShape.CIRCLE)
        c.setLook(moving, save = false)
        assertEquals(PipSettings(), store.saved)
        assertEquals(moving, c.state.value.settings.look)
        assertEquals("layout ${PipLayout(moving)}", port.calls.last())
        c.setLook(moving)
        assertEquals(moving, store.saved.look)
    }

    @Test
    fun `a drag changes only the place, the shape and border stay (SWIRL-514)`() {
        val c = control()
        c.setLook(PipLook(shape = PipShape.CIRCLE, border = 0xFFFFB900))
        c.setPlacement(OverlayPlacement(0.2f, 0.3f, 0.4f), save = false)
        assertEquals(PipLook(OverlayPlacement(0.2f, 0.3f, 0.4f), PipShape.CIRCLE, 0xFFFFB900), c.state.value.settings.look)
        assertEquals(PipShape.CIRCLE, store.saved.look.shape)
        assertEquals(PipLook().placement, store.saved.look.placement)
        c.saveLook()
        assertEquals(c.state.value.settings, store.saved)
    }

    @Test
    fun `too hot turns PiP off but keeps the saved choice`() {
        val c = control()
        c.setEnabled(true)
        port.calls.clear()
        assertNull(c.onHeat(false))
        assertEquals(emptyList<String>(), port.calls)
        assertEquals(PipControl.HEAT_NOTE, c.onHeat(true))
        assertEquals(listOf("pip false"), port.calls)
        assertFalse(c.state.value.on)
        assertTrue(store.saved.enabled)
        // Too hot to turn it back on.
        c.setEnabled(true)
        assertFalse(c.state.value.on)
        assertEquals(PipControl.TOO_HOT, c.state.value.message)
        // Cooled down: the streamer may turn it on again.
        assertNull(c.onHeat(false))
        c.setEnabled(true)
        assertTrue(c.state.value.on)
    }

    @Test
    fun `too hot with PiP off adds no banner note and touches no camera`() {
        val c = control()
        assertNull(c.onHeat(true))
        assertNull(c.onHeat(true))
        assertEquals(emptyList<String>(), port.calls)
    }

    @Test
    fun `cooling down clears the too-hot message and the banner note`() {
        val c = control()
        c.setEnabled(true)
        assertEquals(PipControl.HEAT_NOTE, c.onHeat(true))
        assertEquals(PipControl.TOO_HOT, c.state.value.message)
        assertNull(c.onHeat(false))
        assertNull(c.state.value.message)
        assertNull("the next too hot without PiP on: no note", c.onHeat(true))
    }

    @Test
    fun `a settings reset turns PiP off in memory and in the stream`() {
        val c = control()
        c.setEnabled(true)
        c.swap()
        port.calls.clear()
        c.resetSaved()
        assertEquals(PipSettings(), store.saved)
        assertEquals(PipSettings(), c.state.value.settings)
        assertFalse(c.state.value.on)
        assertEquals(listOf("layout ${PipLayout()}", "pip false"), port.calls)
        // The next change saves from the defaults, not the old in-memory choice.
        c.setLook(PipLook.of(PipCorner.TOP_LEFT, PipSize.SMALL))
        assertFalse(store.saved.enabled)
    }

    @Test
    fun `a 60 fps format greys PiP out and keeps it out of the stream`() {
        val c = control()
        c.setEnabled(true)
        c.setFormat(60, VideoSize(1920, 1080))
        assertEquals("Picture-in-picture needs 30 fps", c.state.value.reason)
        assertNull(c.wanted)
        c.setFormat(30, VideoSize(1920, 1080))
        assertEquals(pair, c.wanted)
        c.setEnabled(false)
        c.setFormat(60, VideoSize(1280, 720))
        port.calls.clear()
        c.setEnabled(true)
        assertFalse(c.state.value.on)
        assertTrue(port.calls.isEmpty())
    }

    @Test
    fun `a main camera fault turns PiP off for the run, the saved choice stays`() {
        val c = control()
        c.setEnabled(true)
        c.turnOff("failed")
        assertNull(c.wanted)
        assertEquals("failed", c.state.value.message)
        assertTrue(store.saved.enabled)
    }

    @Test
    fun `SWIRL-515 a used custom colour is saved first in the recent colours, the look kept`() {
        val c = control()
        c.setLook(PipLook(border = 0xFF7F3FD6), save = false)
        c.rememberColour(0xFF112233)
        c.rememberColour(0xFF7F3FD6)
        assertEquals(listOf(0xFF7F3FD6, 0xFF112233), store.saved.recentColours)
        assertEquals(0xFF7F3FD6, store.saved.look.border)
        assertEquals(store.saved, c.state.value.settings)
    }
}
