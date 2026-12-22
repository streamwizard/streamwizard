package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** White balance and anti-flicker (SWIRL-110): mode choice and the saved setting. */
class CameraImageSettingsTest {
    // CONTROL_AWB_MODE_*: OFF 0, AUTO 1, INCANDESCENT 2, DAYLIGHT 5, CLOUDY_DAYLIGHT 6.
    private val allAwb = setOf(0, 1, 2, 3, 4, 5, 6, 7, 8)

    // CONTROL_AE_ANTIBANDING_MODE_*: OFF 0, 50HZ 1, 60HZ 2, AUTO 3.
    private val allAntibanding = setOf(0, 1, 2, 3)

    @Test
    fun `each preset asks for its own mode when the camera lists it`() {
        assertEquals(listOf(1, 5, 6, 2), WhiteBalance.entries.map { chooseAwbMode(it, allAwb) })
        assertEquals(listOf(3, 1, 2), AntiFlicker.entries.map { chooseAntibandingMode(it, allAntibanding) })
    }

    @Test
    fun `a mode the camera lacks falls back to auto, or to nothing without auto`() {
        assertEquals(1, chooseAwbMode(WhiteBalance.CLOUDY, setOf(0, 1)))
        assertEquals(3, chooseAntibandingMode(AntiFlicker.HZ_50, setOf(0, 3)))
        assertNull(chooseAwbMode(WhiteBalance.DAYLIGHT, emptySet()))
        assertNull(chooseAntibandingMode(AntiFlicker.HZ_60, setOf(0)))
    }

    @Test
    fun `unknown or missing saved keys read as auto`() {
        assertEquals(WhiteBalance.AUTO, WhiteBalance.fromKey(null))
        assertEquals(AntiFlicker.AUTO, AntiFlicker.fromKey("100hz"))
        WhiteBalance.entries.forEach { assertEquals(it, WhiteBalance.fromKey(it.key)) }
        AntiFlicker.entries.forEach { assertEquals(it, AntiFlicker.fromKey(it.key)) }
    }

    @Test
    fun `a choice is saved, published and sent to the running camera`() {
        val port = FakeCameraPort()
        val settings = InMemoryCameraSettings()
        val s = switcher(port, settings)
        assertEquals(0, port.imageChanges) // all auto: nothing to send at load
        s.setWhiteBalance(WhiteBalance.INDOOR)
        s.setAntiFlicker(AntiFlicker.HZ_50)
        assertEquals(WhiteBalance.INDOOR, s.state.value.whiteBalance)
        assertEquals(AntiFlicker.HZ_50, s.state.value.antiFlicker)
        assertEquals(CameraSettings(whiteBalance = WhiteBalance.INDOOR, antiFlicker = AntiFlicker.HZ_50), settings.stored)
        assertEquals(2, port.imageChanges)
    }

    @Test
    fun `a saved non-auto choice is loaded and sent to the camera at load`() {
        val port = FakeCameraPort()
        val s = switcher(port, InMemoryCameraSettings(CameraSettings(antiFlicker = AntiFlicker.HZ_60)))
        assertEquals(AntiFlicker.HZ_60, s.state.value.antiFlicker)
        assertEquals(WhiteBalance.AUTO, s.state.value.whiteBalance)
        assertEquals(1, port.imageChanges)
    }

    @Test
    fun `planCapture carries the camera's modes`() {
        val caps = CameraFixtures.caps("0", Facing.BACK).copy(awbModes = setOf(1, 5), antibandingModes = setOf(3))
        val plan = planCapture(caps)!!
        assertEquals(setOf(1, 5), plan.awbModes)
        assertEquals(setOf(3), plan.antibandingModes)
    }

    @Test
    fun `a camera with only off and auto disables 50 and 60 Hz, and a saved 50 Hz shows as auto with a note`() {
        val s21 = setOf(0, 3) // Galaxy S21+: aeAvailableAntibandingModes [0 3]
        val fresh = antiFlickerChoice(AntiFlicker.AUTO, s21)
        assertEquals(AntiFlicker.AUTO, fresh.shown)
        assertEquals(setOf(AntiFlicker.HZ_50, AntiFlicker.HZ_60), fresh.disabled)
        assertEquals("50 Hz and 60 Hz: not on this camera", fresh.note)

        val saved = antiFlickerChoice(AntiFlicker.HZ_50, s21)
        assertEquals(AntiFlicker.AUTO, saved.shown)
        assertEquals("50 Hz is not on this camera: using Auto", saved.note)
    }

    @Test
    fun `a saved choice on a camera without auto says it uses the camera default`() {
        assertEquals("60 Hz is not on this camera: using the camera default", antiFlickerChoice(AntiFlicker.HZ_60, setOf(0, 1)).note)
    }

    @Test
    fun `a camera with every mode, or not read yet, disables nothing`() {
        assertEquals(AntiFlickerChoice(AntiFlicker.HZ_60, emptySet(), null), antiFlickerChoice(AntiFlicker.HZ_60, allAntibanding))
        assertEquals(AntiFlickerChoice(AntiFlicker.HZ_50, emptySet(), null), antiFlickerChoice(AntiFlicker.HZ_50, emptySet()))
        // Only 50 Hz missing: 60 Hz stays.
        assertEquals(setOf(AntiFlicker.HZ_50), antiFlickerChoice(AntiFlicker.HZ_60, setOf(0, 2, 3)).disabled)
    }

    @Test
    fun `the switcher publishes the current camera's antibanding modes`() {
        val fake = FakeCameraPort()
        val port = object : CameraDevicePort by fake {
            override fun antibandingModes(lens: LensOption) = if (lens.facing == Facing.FRONT) setOf(0, 1, 2, 3) else setOf(0, 3)
        }
        val s = switcher(port, InMemoryCameraSettings())
        assertEquals(setOf(0, 3), s.state.value.antibandingModes)
        s.flip()
        assertEquals(setOf(0, 1, 2, 3), s.state.value.antibandingModes)
    }

    private fun switcher(port: CameraDevicePort, settings: CameraSettingsStore) =
        CameraSwitcher(port, settings, Executor { it.run() }, 36).also { it.load(s24Lenses, it.startLens(s24Lenses), FULL_HD) }
}
