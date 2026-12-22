package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** [CameraInventory.availabilityIds] (SWIRL-168) on the S24-like shape of [CameraFixtures]. */
class CameraInventoryTest {
    private val inventory = CameraInventory(CameraFixtures.s24Cameras, CameraFixtures.s24Physical)

    @Test
    fun `a logical camera counts by its own id only`() {
        assertEquals(setOf("0"), inventory.availabilityIds("0"))
        assertEquals(setOf("1"), inventory.availabilityIds("1"))
    }

    @Test
    fun `a lens exposed as its own id also counts when its logical parent is free`() {
        assertEquals(setOf("2", "0"), inventory.availabilityIds("2"))
    }

    @Test
    fun `the lenses offered all open ids of the camera list`() {
        // So the selected camera is never a physical-only id that Android would not report.
        val listed = CameraFixtures.s24Cameras.map { it.id }.toSet()
        inventory.lenses.forEach { assertTrue("$it", it.cameraId in listed) }
    }
}
