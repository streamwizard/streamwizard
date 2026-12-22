package com.streamwizard.irl.ui

import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.ProcessingSettings
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VolumeKeyZoomTest {

    private class FakeCamera(volumeKeys: VolumeKeyAction) : CameraControl {
        override val state = MutableStateFlow(CameraUiState(volumeKeys = volumeKeys))
        val steps = mutableListOf<Pair<Boolean, Boolean>>()
        override fun zoomStep(up: Boolean, repeat: Boolean) {
            steps += up to repeat
        }
        var flips = 0
        override fun flip() {
            flips++
        }
        override fun selectLens(key: String) = Unit
        override fun setMirrorFrontPreview(mirror: Boolean) = Unit
        override fun useCurrentAsStartCamera() = Unit
        override fun setStartLens(key: String) = Unit
        override fun resetSaved() = Unit
        override fun zoomBy(scale: Float) = Unit
        override fun setVolumeKeys(action: VolumeKeyAction) = Unit
        override fun setKeepZoomOnSwitch(keep: Boolean) = Unit
        override fun setOrientationLock(lock: Boolean) = Unit
        override fun setWhiteBalance(wb: WhiteBalance) = Unit
        override fun setAntiFlicker(flicker: AntiFlicker) = Unit
        override fun setInfinityFocus(on: Boolean) = Unit
        override fun setDisplayRotation(rotation: Int) = Unit
        override fun pinDisplayRotation(pin: Boolean, rotation: Int) = Unit
        override fun setTorch(on: Boolean) = Unit
        override fun focusAt(x: Float, y: Float) = Unit
        override fun lockAt(x: Float, y: Float) = Unit
        override fun setExposureIndex(index: Int) = Unit
        override fun resetFocusExposure() = Unit
        override fun updateProcessing(change: (ProcessingSettings) -> ProcessingSettings) = Unit
    }

    private val up = VolumeKeyZoom.KEYCODE_VOLUME_UP
    private val down = VolumeKeyZoom.KEYCODE_VOLUME_DOWN
    private val keyDown = VolumeKeyZoom.ACTION_DOWN
    private val keyUp = 1

    private var lastAttached: CameraControl? = null

    @After
    fun tearDown() {
        lastAttached?.let(VolumeKeyZoom::detach)
    }

    private fun attach(camera: CameraControl) {
        lastAttached = camera
        VolumeKeyZoom.attach(camera)
    }

    @Test
    fun `with the setting on, volume keys zoom and are consumed`() {
        val cam = FakeCamera(VolumeKeyAction.ZOOM)
        attach(cam)
        assertTrue(VolumeKeyZoom.onKey(up, keyDown, 0))
        assertTrue(VolumeKeyZoom.onKey(up, keyDown, 3))
        assertTrue("the key's up event is consumed too", VolumeKeyZoom.onKey(up, keyUp, 0))
        assertTrue(VolumeKeyZoom.onKey(down, keyDown, 0))
        assertEquals(listOf(true to false, true to true, false to false), cam.steps)
        assertFalse("other keys pass", VolumeKeyZoom.onKey(4, keyDown, 0))
    }

    @Test
    fun `with the setting off or no camera screen, the keys set the volume`() {
        val cam = FakeCamera(VolumeKeyAction.OFF)
        attach(cam)
        assertFalse(VolumeKeyZoom.onKey(up, keyDown, 0))
        assertTrue(cam.steps.isEmpty())
        VolumeKeyZoom.detach(cam)
        assertFalse(VolumeKeyZoom.onKey(up, keyDown, 0))
    }

    @Test
    fun `with flip chosen, a press of either key flips once and nothing zooms`() {
        val cam = FakeCamera(VolumeKeyAction.FLIP)
        attach(cam)
        assertTrue(VolumeKeyZoom.onKey(up, keyDown, 0))
        assertTrue("a held key repeats: no second flip, still consumed", VolumeKeyZoom.onKey(up, keyDown, 1))
        assertTrue(VolumeKeyZoom.onKey(up, keyUp, 0))
        assertTrue(VolumeKeyZoom.onKey(down, keyDown, 0))
        assertEquals(2, cam.flips)
        assertTrue(cam.steps.isEmpty())
    }

    @Test
    fun `paused (touch lock, dark screen), flip does nothing`() {
        val cam = FakeCamera(VolumeKeyAction.FLIP)
        attach(cam)
        val owner = Any()
        VolumeKeyZoom.pause(owner)
        try {
            assertFalse(VolumeKeyZoom.onKey(up, keyDown, 0))
        } finally {
            VolumeKeyZoom.resume(owner)
        }
        assertEquals(0, cam.flips)
    }

    @Test
    fun `only the attached camera is detached`() {
        val old = FakeCamera(VolumeKeyAction.ZOOM)
        val new = FakeCamera(VolumeKeyAction.ZOOM)
        attach(old)
        attach(new)
        VolumeKeyZoom.detach(old) // the old screen's dispose runs after the new one attached
        assertTrue(VolumeKeyZoom.onKey(up, keyDown, 0))
        assertEquals(1, new.steps.size)
        assertTrue(old.steps.isEmpty())
    }
}
