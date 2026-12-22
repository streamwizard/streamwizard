package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.PipAvailability
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipPair
import com.streamwizard.irl.media.camera.PipPort
import com.streamwizard.irl.media.camera.PipSettings
import com.streamwizard.irl.media.camera.PipSettingsStore
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.media.gl.PipLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/** SWIRL-347: the rail's PiP button shows what the stream does, not only the saved switch. */
class LivePipTest {
    private val pair = PipAvailability(PipPair("0", "1"), null)

    @Test
    fun `a phone without a camera pair gets no button`() {
        assertNull(pipButton(PipState(availability = PipAvailability(null, PipAvailability.NO_PAIR)), {}))
        assertNull(pipButton(PipState(), {}))
    }

    @Test
    fun `a saved on that the format rules out shows greyed and off, and the flip stays a flip`() {
        val b = pipButton(PipState(availability = pair, formatReason = "Not at 60 fps", on = true), {})!!
        assertFalse(b.on)
        assertFalse(b.swaps)
        assertEquals("Not at 60 fps", b.reason)
    }

    @Test
    fun `on but not running, the flip stays a flip and a tap turns it off`() {
        val taps = mutableListOf<Boolean>()
        val b = pipButton(PipState(availability = pair, on = true, active = false), taps::add)!!
        assertTrue(b.on)
        assertFalse(b.swaps)
        b.onClick()
        assertEquals(listOf(false), taps)
    }

    @Test
    fun `while the small camera runs the flip swaps`() {
        assertTrue(pipButton(PipState(availability = pair, on = true, active = true), {})!!.swaps)
    }

    private val cameraCalls = mutableListOf<String>()
    private val camera = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(CameraControl::class.java)) { _, m, _ -> cameraCalls += m.name } as CameraControl
    private val store = object : PipSettingsStore {
        var saved = PipSettings(enabled = true)

        override fun load() = saved

        override fun save(settings: PipSettings) {
            saved = settings
        }
    }
    private val control = PipControl(store, Runnable::run, { pair }).also {
        it.port = object : PipPort {
            override fun prepareMain(pair: PipPair) = Unit

            override fun applyPip(on: Boolean) = Unit

            override fun applyLayout(layout: PipLayout) = Unit
        }
    }

    @Test
    fun `PiP on but no small camera - a flip and a lens choice reach the camera, nothing swaps`() {
        val c = pipCamera(camera, control, smallCameraRuns = false)
        c.flip()
        c.selectLens("tele")
        assertEquals(listOf("flip", "selectLens"), cameraCalls)
        assertFalse(store.saved.frontBig)
    }

    @Test
    fun `the small camera runs - a flip swaps the pictures and the main camera stays`() {
        val c = pipCamera(camera, control, smallCameraRuns = true)
        c.flip()
        c.selectLens("tele")
        assertEquals(emptyList<String>(), cameraCalls)
        assertTrue(store.saved.frontBig)
    }
}
