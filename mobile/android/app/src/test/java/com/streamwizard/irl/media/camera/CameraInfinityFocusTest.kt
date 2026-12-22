package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.BACK_FOCUS
import com.streamwizard.irl.media.camera.CameraFixtures.FRONT_FOCUS
import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Infinity focus (SWIRL-436): a saved setting that holds on every lens with manual focus. */
class CameraInfinityFocusTest {
    private val direct = Executor { it.run() }

    private fun switcher(port: FakeCameraPort, settings: InMemoryCameraSettings = InMemoryCameraSettings()) =
        CameraSwitcher(port, settings, direct, 36).also { it.load(s24Lenses, it.startLens(s24Lenses), FULL_HD) }

    @Test
    fun `manual focus needs a movable lens and AF off`() {
        // CONTROL_AF_MODE_*: OFF 0, AUTO 1, CONTINUOUS_VIDEO 3.
        assertTrue(manualFocusSupported(10f, setOf(0, 1, 3)))
        assertFalse("fixed focus: minimum focus distance 0", manualFocusSupported(0f, setOf(0, 1, 3)))
        assertFalse("not reported", manualFocusSupported(null, setOf(0, 1, 3)))
        assertFalse("no AF OFF", manualFocusSupported(10f, setOf(1, 3)))
    }

    @Test
    fun `infinity holds only with the setting on and a lens that can`() {
        assertTrue(infinityFocusActive(true, BACK_FOCUS))
        assertFalse(infinityFocusActive(false, BACK_FOCUS))
        assertFalse(infinityFocusActive(true, FRONT_FOCUS))
        assertFalse(infinityFocusActive(true, FocusExposureSupport.NONE))
    }

    @Test
    fun `turning it on is saved, published and sent to the running camera`() {
        val port = FakeCameraPort()
        val settings = InMemoryCameraSettings()
        val s = switcher(port, settings)
        assertEquals("off by default: nothing to send at load", 0, port.imageChanges)
        s.setInfinityFocus(true)
        assertTrue(settings.stored.infinityFocus)
        assertTrue(s.state.value.infinityFocus)
        assertTrue(s.state.value.focusAtInfinity)
        assertEquals(1, port.imageChanges)
    }

    @Test
    fun `a saved setting is loaded and sent to the camera at load`() {
        val port = FakeCameraPort()
        val s = switcher(port, InMemoryCameraSettings(CameraSettings(infinityFocus = true)))
        assertTrue(s.state.value.focusAtInfinity)
        assertEquals(1, port.imageChanges)
    }

    @Test
    fun `it survives a flip to a fixed-focus front lens and back`() {
        val s = switcher(FakeCameraPort())
        s.setInfinityFocus(true)
        s.flip()
        assertEquals(Facing.FRONT, s.state.value.current?.facing)
        assertTrue("the setting stays", s.state.value.infinityFocus)
        assertFalse("the front lens has fixed focus: normal AF", s.state.value.focusAtInfinity)
        s.flip()
        assertEquals(Facing.BACK, s.state.value.current?.facing)
        assertTrue("back again: infinity again", s.state.value.focusAtInfinity)
    }

    @Test
    fun `a tap keeps working for exposure, turning infinity off sends a tapped point back to auto`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.setInfinityFocus(true)
        s.focusAt(0.3f, 0.3f)
        s.setExposureIndex(2)
        assertEquals(FocusMode.POINT, s.state.value.focus.mode)
        s.setInfinityFocus(false)
        assertEquals("EV kept", FocusExposure(evIndex = 2), s.state.value.focus)
        assertEquals(FocusExposure(evIndex = 2) to false, port.focusChanges.last())
    }

    @Test
    fun `reset turns it off`() {
        val settings = InMemoryCameraSettings(CameraSettings(infinityFocus = true))
        val s = switcher(FakeCameraPort(), settings)
        s.lockAt(0.5f, 0.5f)
        s.resetSaved()
        assertFalse(s.state.value.infinityFocus)
        assertFalse(settings.stored.infinityFocus)
        assertEquals(FocusMode.AUTO, s.state.value.focus.mode)
    }
}
