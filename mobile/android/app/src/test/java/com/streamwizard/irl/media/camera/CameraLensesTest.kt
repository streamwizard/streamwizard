package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.emulatorCameras
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import com.streamwizard.irl.media.camera.CameraFixtures.separateIdCameras
import com.streamwizard.irl.media.camera.CameraFixtures.singleCamera
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraLensesTest {

    private fun List<LensOption>.describe() = map { "${it.facing.key} ${it.label} id${it.cameraId} r${it.zoomRatio}" }

    @Test
    fun `S24 shape - back lenses are zoom ratios on the logical camera, front is one lens`() {
        assertEquals(
            listOf("back 0.6x id0 r0.6", "back 1x id0 r1.0", "back 3x id0 r3.0", "back 5x id0 r5.0", "front 1x id1 r1.0"),
            s24Lenses.describe(),
        )
        assertEquals(listOf(LensKind.ULTRA_WIDE, LensKind.WIDE, LensKind.TELE, LensKind.TELE, LensKind.WIDE), s24Lenses.map { it.kind })
        // The ultra-wide also exposed as its own id "2" is the same lens: offered once, by zoom (no reopen).
        assertTrue(s24Lenses.none { it.cameraId == "2" })
        assertEquals(listOf("0", "1"), s24Lenses.filter { it.isMain }.map { it.cameraId })
    }

    @Test
    fun `phones that expose every lens as its own id get lenses that reopen the camera`() {
        val lenses = buildLenses(separateIdCameras)
        // Macro (another wide) and the depth camera are not offered.
        assertEquals(listOf("back 0.5x id2 r1.0", "back 1x id0 r1.0", "back 2x id3 r1.0", "front 1x id1 r1.0"), lenses.describe())
    }

    @Test
    fun `a phone with one camera gets one lens and no flip`() {
        val lenses = buildLenses(singleCamera)
        assertEquals(listOf("back 1x id0 r1.0"), lenses.describe())
        assertNull(flipTarget(lenses, lenses.single(), emptyMap()))
        assertFalse(CameraUiState(lenses = lenses, current = lenses.single()).canFlip)
    }

    @Test
    fun `without focal lengths only the main camera of each side is offered (emulator)`() {
        val lenses = buildLenses(emulatorCameras)
        assertEquals(listOf("back 1x id0 r1.0", "front 1x id1 r1.0"), lenses.describe())
        assertTrue(CameraUiState(lenses = lenses, current = lenses.first()).canFlip)
    }

    @Test
    fun `an ultra-wide is reachable by zoom only when the zoom range goes below 1`() {
        val cameras = CameraFixtures.s24Cameras.map {
            if (it.id == "0") it.copy(caps = it.caps!!.copy(zoomRatioRange = ZoomRange(1f, 4f))) else it
        }
        val back = buildLenses(cameras, CameraFixtures.s24Physical).filter { it.facing == Facing.BACK }
        // No 0.6 zoom: the ultra-wide comes from its own id "2"; 5x is beyond the range of 4.
        assertEquals(listOf("back 0.6x id2 r1.0", "back 1x id0 r1.0", "back 3x id0 r3.0"), back.describe())
    }

    @Test
    fun `below API 30 (no zoom ratio range) physical lenses of a logical camera are not offered`() {
        val cameras = CameraFixtures.s24Cameras.map { it.copy(caps = it.caps!!.copy(zoomRatioRange = null)) }
        val back = buildLenses(cameras, CameraFixtures.s24Physical).filter { it.facing == Facing.BACK }
        assertEquals(listOf("back 0.6x id2 r1.0", "back 1x id0 r1.0"), back.describe())
    }

    @Test
    fun `cameras without video sizes are skipped`() {
        val cameras = listOf(
            CameraDescription("0", Facing.BACK, caps = CameraFixtures.caps("0", Facing.BACK, sizes = emptyList())),
            CameraDescription("1", Facing.BACK, caps = CameraFixtures.caps("1", Facing.BACK)),
        )
        assertEquals(listOf("back 1x id1 r1.0"), buildLenses(cameras).describe())
        assertTrue(buildLenses(emptyList()).isEmpty())
    }

    @Test
    fun `factor labels, keys and tele snapping`() {
        assertEquals("0.6", formatFactor(0.6f))
        assertEquals("1", formatFactor(1f))
        assertEquals("3", formatFactor(3f))
        assertEquals("2.8", formatFactor(2.84f))
        assertEquals(3f, snapTeleFactor(2.84f))
        assertEquals(5f, snapTeleFactor(4.7f))
        assertEquals(2.5f, snapTeleFactor(2.5f))
        assertEquals(listOf("back/ultrawide/0.6", "back/wide/1", "back/tele/3", "back/tele/5", "front/wide/1"), s24Lenses.map { it.key })
        assertEquals(0.61f, CameraFixtures.s24Physical.getValue("2").equivalentFocalMm!! / CameraFixtures.s24Cameras[0].equivalentFocalMm!!, 0.01f)
    }

    @Test
    fun `start lens - saved lens, else nearest of that kind, else that side's main, else back main`() {
        val lenses = s24Lenses
        assertEquals("back/wide/1", resolveStartLens(lenses, null)!!.key)
        assertEquals("back/tele/3", resolveStartLens(lenses, "back/tele/3")!!.key)
        assertEquals("front/wide/1", resolveStartLens(lenses, "front/wide/1")!!.key)
        // Saved on another phone or before an update: nearest tele, else the side's main camera.
        assertEquals("back/tele/3", resolveStartLens(lenses, "back/tele/3.5")!!.key)
        assertEquals("back/tele/5", resolveStartLens(lenses, "back/tele/7")!!.key)
        assertEquals("front/wide/1", resolveStartLens(lenses, "front/ultrawide/0.8")!!.key)
        assertEquals("back/wide/1", resolveStartLens(lenses, "garbage")!!.key)
        assertEquals("back/wide/1", resolveStartLens(lenses, "")!!.key)
        // A front start camera on a phone with only a back camera.
        assertEquals("back/wide/1", resolveStartLens(buildLenses(singleCamera), "front/wide/1")!!.key)
        assertNull(resolveStartLens(emptyList(), "back/wide/1"))
        // A phone with only a front camera starts there.
        val frontOnly = buildLenses(listOf(CameraDescription("7", Facing.FRONT, caps = CameraFixtures.caps("7", Facing.FRONT))))
        assertEquals("front/wide/1", resolveStartLens(frontOnly, null)!!.key)
    }

    @Test
    fun `flip goes to the other side's last lens, else its main camera`() {
        val lenses = s24Lenses
        val back3 = lenses.first { it.key == "back/tele/3" }
        val front = lenses.first { it.facing == Facing.FRONT }
        assertEquals(front, flipTarget(lenses, back3, emptyMap()))
        assertEquals(back3, flipTarget(lenses, front, mapOf(Facing.BACK to back3, Facing.FRONT to front)))
        assertEquals(lenses.first { it.key == "back/wide/1" }, flipTarget(lenses, front, emptyMap()))
    }
}
