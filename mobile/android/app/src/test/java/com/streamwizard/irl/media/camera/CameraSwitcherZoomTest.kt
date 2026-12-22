package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraSwitcherZoomTest {
    private val direct = Executor { it.run() }
    private val lenses = s24Lenses
    private fun lens(key: String) = lenses.first { it.key == key }

    private fun switcher(port: FakeCameraPort = FakeCameraPort(), settings: CameraSettingsStore = InMemoryCameraSettings()) =
        CameraSwitcher(port, settings, direct, 36).also { it.load(lenses, it.startLens(lenses), FULL_HD) }

    @Test
    fun `the S24 back camera zooms over its whole ratio range`() {
        val s = switcher()
        val st = s.state.value
        assertEquals(1f, st.zoom)
        assertEquals(ZoomSupport(ZoomMethod.RATIO, ZoomRange(0.6f, 10f)), st.zoomSupport)
    }

    @Test
    fun `pinch zooms on the running camera without a switch or session restart`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.zoomBy(2f)
        assertEquals(2f, s.state.value.zoom)
        assertEquals(lens("back/wide/1"), s.state.value.selectedLens)
        s.zoomBy(1.6f)
        assertEquals(3.2f, s.state.value.zoom, 1e-5f)
        // The phone is on its 3x lens now: the 3x button lights up.
        assertEquals(lens("back/tele/3"), s.state.value.selectedLens)
        s.zoomBy(100f)
        assertEquals(10f, s.state.value.zoom)
        s.zoomBy(0.001f)
        assertEquals(0.6f, s.state.value.zoom)
        assertEquals(lens("back/ultrawide/0.6"), s.state.value.selectedLens)
        assertTrue("only zoom requests, no camera moves", port.moves.isEmpty())
        assertEquals(listOf(2f, 3.2f, 10f, 0.6f), port.zooms.map { (it * 10).toInt() / 10f })
        // At the limit a further pinch sends nothing.
        s.zoomBy(0.5f)
        assertEquals(4, port.zooms.size)
    }

    @Test
    fun `volume keys step the zoom`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.zoomStep(up = true, repeat = false)
        assertEquals(1.2f, s.state.value.zoom, 1e-6f)
        s.zoomStep(up = true, repeat = true)
        assertEquals(1.248f, s.state.value.zoom, 1e-5f)
        s.zoomStep(up = false, repeat = false)
        s.zoomStep(up = false, repeat = false)
        assertEquals("crossing 1x stops there", 1f, s.state.value.zoom)
        assertEquals(1f, port.cameraZoom)
    }

    @Test
    fun `a lens button sets its own zoom, also after a pinch`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.zoomBy(2f)
        s.selectLens("back/wide/1")
        assertEquals(1f, s.state.value.zoom)
        assertEquals(SwitchAction.Zoom(1f), port.moves.single())
        s.selectLens("back/tele/5")
        assertEquals(5f, s.state.value.zoom)
    }

    @Test
    fun `a flip resets the zoom to 1x, unless keep zoom is on`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.zoomBy(2.4f)
        s.flip()
        assertEquals(Facing.FRONT, s.state.value.current!!.facing)
        assertEquals(1f, s.state.value.zoom)
        assertEquals(1f, port.cameraZoom)
        s.flip()
        assertEquals("back main, its own 1x", 1f, s.state.value.zoom)

        s.setKeepZoomOnSwitch(true)
        s.zoomBy(2.4f)
        s.flip()
        assertEquals(2.4f, s.state.value.zoom, 1e-5f)
        assertEquals(ZoomSupport(ZoomMethod.RATIO, ZoomRange(1f, 8f)), s.state.value.zoomSupport)
        // 0.6x has no counterpart on the front camera: clamped to its range.
        s.flip()
        s.zoomBy(0.1f)
        s.flip()
        assertEquals(1f, s.state.value.zoom)
    }

    /**
     * A flip recreates the video encoder (SWIRL-107); the new run opens the camera at the zoom the
     * switch asked for (the pipeline's `CameraSelection`, see [CameraSelectionTest]), so the
     * target lens's zoom, or the kept factor, is what the new encoder sees.
     */
    @Test
    fun `the new encoder of a flip runs at the target lens's zoom, or the kept one`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.selectLens("back/tele/3")
        s.zoomBy(1.4f) // pinched on to 4.2x on the back camera
        s.flip()
        s.flip()
        // Back on the back camera at the 3x lens's own zoom (its lens), not the pinched 4.2x or 1x.
        assertEquals(listOf("1" to 1f, "0" to 3f), port.newEncoders)
        assertEquals(3f, s.state.value.zoom)

        s.setKeepZoomOnSwitch(true)
        s.zoomBy(2f) // 6x
        s.flip()
        assertEquals("kept, within the front camera's range", "1" to 6f, port.newEncoders.last())
        s.zoomBy(2f) // 8x: the front camera's top
        s.flip()
        assertEquals("0" to 8f, port.newEncoders.last())
        assertEquals("one per flip; the 3x button and the pinches made none", 4, port.newEncoders.size)
    }

    @Test
    fun `crop zoom where the camera has no zoom ratio range`() {
        val cropCaps = mapOf(
            "0" to CameraFixtures.caps("0", Facing.BACK, maxCropZoom = 8f),
            "1" to CameraFixtures.caps("1", Facing.FRONT, maxCropZoom = 4f),
        )
        val port = FakeCameraPort(capsById = cropCaps, sdkInt = 29)
        val s = switcher(port)
        assertEquals(ZoomSupport(ZoomMethod.CROP, ZoomRange(1f, 8f)), s.state.value.zoomSupport)
        s.zoomBy(0.5f)
        assertEquals("crop cannot zoom out past the full sensor", 1f, s.state.value.zoom)
        s.zoomBy(20f)
        assertEquals(8f, s.state.value.zoom)
        s.flip()
        assertEquals(ZoomSupport(ZoomMethod.CROP, ZoomRange(1f, 4f)), s.state.value.zoomSupport)
        assertEquals(1f, s.state.value.zoom)
    }

    @Test
    fun `zoom options are saved on the phone`() {
        val settings = InMemoryCameraSettings()
        val s = switcher(settings = settings)
        s.setVolumeKeys(VolumeKeyAction.ZOOM)
        s.setKeepZoomOnSwitch(true)
        assertEquals(CameraSettings(volumeKeys = VolumeKeyAction.ZOOM, keepZoomOnSwitch = true), settings.stored)
        val next = switcher(settings = settings).state.value
        assertEquals(VolumeKeyAction.ZOOM, next.volumeKeys)
        assertTrue(next.keepZoomOnSwitch)
    }

    @Test
    fun `the start camera saved after a pinch is the lens the zoom is on`() {
        val settings = InMemoryCameraSettings()
        val s = switcher(settings = settings)
        s.zoomBy(3.2f)
        s.useCurrentAsStartCamera()
        assertEquals("back/tele/3", settings.stored.startLensKey)
    }
}
