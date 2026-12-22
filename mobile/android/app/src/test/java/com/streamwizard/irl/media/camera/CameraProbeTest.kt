package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** [cameraProbeLines] (SWIRL-300): what logcat and the Camera test screen show. */
class CameraProbeTest {
    private val build = DeviceBuild("samsung", "SM-G996B", "t2s", "14", 34, "UP1A.231005.007.G996BXXS9FXK1", "G996BXXS9FXK1", "2024-11-01")

    private val back = CameraProbeEntry(
        id = "0",
        logicalParent = null,
        facing = Facing.BACK,
        hardwareLevel = 3,
        fpsRanges = listOf(FpsRange(15, 30), FpsRange(30, 30), FpsRange(60, 60)),
        videoStabilizationModes = listOf(0, 1, 2),
        opticalStabilizationModes = listOf(1),
        dynamicRangeProfiles = listOf(1L, 2L, 8L),
        zoomRatioRange = ZoomRange(0.5f, 30f),
        streamUseCases = listOf(0L, 1L, 3L, 5L),
    )

    @Test
    fun `the device comes first, then one line per camera`() {
        val lines = cameraProbeLines(build, listOf(back))
        assertEquals(
            "device samsung SM-G996B (t2s), Android 14 (API 34), build UP1A.231005.007.G996BXXS9FXK1, " +
                "incremental G996BXXS9FXK1, security patch 2024-11-01",
            lines[0],
        )
        assertEquals(
            "camera 0 back: level LEVEL_3, fps [15,30] [30,30] [60,60], video stab OFF ON PREVIEW, ois ON, " +
                "dynamic range STANDARD HLG10 HDR10_PLUS, zoom [0.5,30.0], use cases DEFAULT PREVIEW VIDEO_RECORD VIDEO_CALL, " +
                "timestamp n/a, concurrent size n/a",
            lines[1],
        )
        assertEquals(2, lines.size)
    }

    @Test
    fun `the concurrent camera line follows the device, and each camera its clock and concurrent size`() {
        val paired = back.copy(timestampSource = 1, concurrentSize = VideoSize(1920, 1440))
        val lines = cameraProbeLines(build, listOf(paired), ConcurrentCameras(true, listOf(listOf("0", "1"), listOf("0", "3")), 33))
        assertEquals("concurrent cameras: feature yes, pairs 0+1 0+3, media performance class 33", lines[1])
        assertTrue(lines[2], lines[2].endsWith(", timestamp REALTIME, concurrent size 1920x1440"))
        assertEquals(3, lines.size)
    }

    @Test
    fun `no concurrent support says so`() {
        assertEquals(
            "concurrent cameras: feature no, pairs none, media performance class none",
            cameraProbeLines(build, emptyList(), ConcurrentCameras(false, emptyList(), 0))[1],
        )
        assertEquals(
            "concurrent cameras: feature no, pairs n/a, media performance class none",
            cameraProbeLines(build, emptyList(), ConcurrentCameras(false, null, 0))[1],
        )
    }

    @Test
    fun `a physical camera names its logical parent and missing keys say so`() {
        val physical = CameraProbeEntry("3", "0", Facing.BACK, null, emptyList(), emptyList(), emptyList(), null, null, null)
        assertEquals(
            "physical 3 back (in 0): level n/a, fps n/a, video stab none, ois none, dynamic range n/a, zoom n/a, use cases n/a, " +
                "timestamp n/a, concurrent size n/a",
            cameraProbeLines(build, listOf(physical))[1],
        )
    }

    @Test
    fun `each lens says whether 60 fps is offered, from its camera's fixed range`() {
        val lenses = buildLenses(CameraFixtures.s24Cameras, CameraFixtures.s24Physical)
        val caps = mapOf(
            "0" to CameraFixtures.caps("0", Facing.BACK, fps = listOf(FpsRange(30, 30), FpsRange(60, 60))),
            "1" to CameraFixtures.caps("1", Facing.FRONT, fps = listOf(FpsRange(15, 30), FpsRange(30, 60))),
        )
        val lines = lensFpsLines(lenses, caps::get)
        assertEquals(lenses.size, lines.size)
        lenses.zip(lines).forEach { (lens, line) ->
            assertTrue(line, line.startsWith("lens $lens: 60 fps "))
            assertTrue(line, line.endsWith(if (lens.cameraId == "0") "yes" else "no"))
        }
    }

    @Test
    fun `unknown values are printed as numbers`() {
        val odd = back.copy(hardwareLevel = 9, opticalStabilizationModes = listOf(7), streamUseCases = listOf(0x10000L))
        val line = cameraProbeLines(build, listOf(odd))[1]
        assertTrue(line, "level ?9" in line && "ois ?7" in line && "use cases ?65536" in line)
    }
}
