package com.streamwizard.irl.media.camera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowCameraCharacteristics

/** [CameraInventory.read] on Robolectric's camera service: the probe (SWIRL-300) never costs a camera. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CameraInventoryReadTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Before
    fun addBackCamera() {
        val chars = ShadowCameraCharacteristics.newCameraCharacteristics()
        shadowOf(chars).set(CameraCharacteristics.LENS_FACING, CameraCharacteristics.LENS_FACING_BACK)
        shadowOf(chars).set(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL, CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_FULL)
        shadowOf(context.getSystemService(CameraManager::class.java)).addCamera("0", chars)
    }

    @Test
    fun `the probe reads each camera into one line`() {
        val inventory = CameraInventory.read(context)
        assertEquals(listOf("0"), inventory.cameras.map { it.id })
        assertTrue(inventory.probe.joinToString("\n"), inventory.probe.any { it.startsWith("camera 0 back: level FULL") })
    }

    @Test
    fun `a probe key that throws drops only the probe line, not the camera`() {
        val inventory = CameraInventory.read(context) { _, _, _, _ -> throw IllegalArgumentException("HAL error") }
        assertEquals(listOf("0"), inventory.cameras.map { it.id })
        assertTrue(inventory.probe.first().startsWith("device "))
        assertFalse(inventory.probe.joinToString("\n"), inventory.probe.any { it.startsWith("camera ") })
    }
}
