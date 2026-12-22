package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.BACK_FOCUS
import com.streamwizard.irl.media.camera.CameraFixtures.FRONT_FOCUS
import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraSwitcherFocusTest {
    private val direct = Executor { it.run() }
    private val lenses = s24Lenses

    private fun switcher(port: FakeCameraPort) =
        CameraSwitcher(port, InMemoryCameraSettings(), direct, 36).also { it.load(lenses, it.startLens(lenses), FULL_HD) }

    @Test
    fun `the back camera starts in auto with its support`() {
        val st = switcher(FakeCameraPort()).state.value
        assertEquals(FocusExposure(), st.focus)
        assertEquals(BACK_FOCUS, st.focusSupport)
    }

    @Test
    fun `tap focuses at the point, long press locks, both are new taps`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.focusAt(0.25f, 0.75f)
        assertEquals(FocusExposure(FocusMode.POINT, 0.25f, 0.75f), s.state.value.focus)
        s.lockAt(2f, -1f)
        assertEquals("clamped to the view", FocusExposure(FocusMode.LOCKED, 1f, 0f), s.state.value.focus)
        assertEquals(listOf(true, true), port.focusChanges.map { it.second })
    }

    @Test
    fun `EV is clamped and kept with the point, reset goes back to auto at 0`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.focusAt(0.5f, 0.5f)
        s.setExposureIndex(99)
        assertEquals(12, s.state.value.focus.evIndex)
        assertEquals(FocusMode.POINT, s.state.value.focus.mode)
        s.setExposureIndex(12)
        assertEquals("same value sends nothing", 2, port.focusChanges.size)
        assertEquals(false, port.focusChanges.last().second)
        s.resetFocusExposure()
        assertEquals(FocusExposure(), s.state.value.focus)
        s.resetFocusExposure()
        assertEquals("already auto", 3, port.focusChanges.size)
    }

    @Test
    fun `EV works in auto too`() {
        val s = switcher(FakeCameraPort())
        s.setExposureIndex(-3)
        assertEquals(FocusExposure(evIndex = -3), s.state.value.focus)
    }

    @Test
    fun `a flip or a lens change resets to auto with EV 0`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.lockAt(0.1f, 0.1f)
        s.setExposureIndex(4)
        s.flip()
        assertEquals(FocusExposure(), s.state.value.focus)
        assertEquals(FRONT_FOCUS, s.state.value.focusSupport)
        assertEquals(FocusExposure() to false, port.focusChanges.last())
        // A fixed-focus front camera still meters at a tap.
        s.focusAt(0.4f, 0.4f)
        assertEquals(FocusMode.POINT, s.state.value.focus.mode)
        s.flip()
        s.focusAt(0.4f, 0.4f)
        // A lens of the same logical camera (only a new zoom ratio) also starts in auto.
        s.selectLens("back/tele/3")
        assertEquals(FocusExposure(), s.state.value.focus)
        assertEquals(FocusExposure() to false, port.focusChanges.last())
    }

    @Test
    fun `turning the phone to the other landscape side resets a tapped point to auto, keeping EV`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.setDisplayRotation(1)
        s.focusAt(0.3f, 0.3f)
        s.setExposureIndex(2)
        s.setDisplayRotation(1)
        assertEquals("same rotation keeps it", FocusMode.POINT, s.state.value.focus.mode)
        s.setDisplayRotation(3)
        assertEquals(FocusExposure(evIndex = 2), s.state.value.focus)
        assertEquals(FocusExposure(evIndex = 2) to false, port.focusChanges.last())
        // In auto, a turn keeps the EV.
        s.setDisplayRotation(1)
        assertEquals(FocusExposure(evIndex = 2), s.state.value.focus)
    }

    @Test
    fun `a portrait value on the way back to the same side keeps the point`() {
        val s = switcher(FakeCameraPort())
        s.setDisplayRotation(1)
        s.focusAt(0.3f, 0.3f)
        s.setDisplayRotation(0)
        s.setDisplayRotation(1)
        assertEquals(FocusMode.POINT, s.state.value.focus.mode)
        assertTrue(landscapeTurn(1, 3) && landscapeTurn(3, 1))
        assertTrue(!landscapeTurn(null, 3) && !landscapeTurn(0, 3) && !landscapeTurn(3, 3))
    }

    @Test
    fun `the front mirror toggle resets a tapped point, keeping EV, then rebuilds`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.flip()
        s.focusAt(0.2f, 0.6f)
        s.setExposureIndex(-2)
        s.setMirrorFrontPreview(false)
        assertEquals(FocusExposure(evIndex = -2), s.state.value.focus)
        assertEquals(1, port.mirrorChanges)
    }

    @Test
    fun `a switch in auto sends nothing`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.flip()
        assertTrue(port.focusChanges.isEmpty())
    }

    @Test
    fun `a camera without regions ignores taps`() {
        val port = FakeCameraPort(
            capsById = CameraFixtures.s24Cameras.associate { it.id to it.caps!!.copy(focusSupport = FocusExposureSupport.NONE) },
        )
        val s = switcher(port)
        s.focusAt(0.5f, 0.5f)
        assertEquals(FocusExposure(), s.state.value.focus)
        assertTrue(port.focusChanges.isEmpty())
    }
}
