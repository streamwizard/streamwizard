package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Cameras
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Torch (SWIRL-111) in [CameraSwitcher]: back camera with a flash only, off when that ends. */
class CameraTorchTest {
    private val lenses = s24Lenses
    private fun lens(key: String) = lenses.first { it.key == key }

    /** The S24 fixture with a flash on the back logical camera "0" (and the front "1" too, to prove front never gets it). */
    private fun port(flashIds: Set<String> = setOf("0", "1")) = FakeCameraPort(
        capsById = s24Cameras.associate { it.id to it.caps!!.copy(hasFlash = it.id in flashIds) },
    )

    private fun switcher(port: FakeCameraPort) =
        CameraSwitcher(port, InMemoryCameraSettings(), Executor { it.run() }, 36).also { it.load(lenses, it.startLens(lenses), FULL_HD) }

    @Test
    fun `only a back camera with a flash supports the torch`() {
        assertTrue(torchSupported(Facing.BACK, hasFlash = true))
        assertFalse(torchSupported(Facing.BACK, hasFlash = false))
        assertFalse(torchSupported(Facing.FRONT, hasFlash = true))
    }

    @Test
    fun `torch turns on and off on the back camera without a camera move`() {
        val port = port()
        val s = switcher(port)
        assertTrue(s.state.value.torchSupported)
        s.setTorch(true)
        assertTrue(s.state.value.torch)
        s.setTorch(true) // no change, no new request
        s.setTorch(false)
        assertFalse(s.state.value.torch)
        assertEquals(2, port.torchChanges)
        assertTrue(port.moves.isEmpty())
    }

    @Test
    fun `a camera without a flash ignores the torch`() {
        val port = port(flashIds = emptySet())
        val s = switcher(port)
        assertFalse(s.state.value.torchSupported)
        s.setTorch(true)
        assertFalse(s.state.value.torch)
        assertEquals(0, port.torchChanges)
    }

    @Test
    fun `flip to the front turns the torch off, a back lens keeps it`() {
        val port = port()
        val s = switcher(port)
        s.setTorch(true)
        s.selectLens("back/tele/3")
        assertTrue(s.state.value.torch)
        s.flip()
        assertEquals(Facing.FRONT, s.state.value.current?.facing)
        assertFalse(s.state.value.torch)
        assertFalse(s.state.value.torchSupported)
        s.flip()
        assertTrue(s.state.value.torchSupported)
        assertFalse(s.state.value.torch) // back again: the streamer turns it on again
    }

    /** Back camera "2" as a lens button of its own (the S24 fixture folds it into "0"'s zoom range). */
    private val ultraWide2 = LensOption("2", Facing.BACK, LensKind.ULTRA_WIDE, 0.5f)

    @Test
    fun `a move to a back camera without a flash turns the torch off`() {
        val port = port(flashIds = setOf("0"))
        val all = lenses + ultraWide2
        val s = CameraSwitcher(port, InMemoryCameraSettings(), Executor { it.run() }, 36).also { it.load(all, it.startLens(all), FULL_HD) }
        s.setTorch(true)
        val changes = port.torchChanges
        s.selectLens(ultraWide2.key)
        assertEquals(ultraWide2, s.state.value.current)
        assertFalse(s.state.value.torch)
        assertFalse(s.state.value.torchSupported)
        assertEquals(changes + 1, port.torchChanges)
    }

    @Test
    fun `an unavailable lens keeps the torch on`() {
        // Camera "2" is missing from the port: moveTo answers Unavailable.
        val port = FakeCameraPort(capsById = s24Cameras.filter { it.id != "2" }.associate { it.id to it.caps!!.copy(hasFlash = it.id == "0") })
        val all = lenses + ultraWide2
        val s = CameraSwitcher(port, InMemoryCameraSettings(), Executor { it.run() }, 36).also { it.load(all, it.startLens(all), FULL_HD) }
        s.setTorch(true)
        s.selectLens(ultraWide2.key)
        assertEquals("0", s.state.value.current?.cameraId) // still on the camera with the flash
        assertTrue(s.state.value.torch)
        assertTrue(s.state.value.torchSupported)
    }
}
