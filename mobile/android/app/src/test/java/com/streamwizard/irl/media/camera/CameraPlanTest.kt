package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraPlanTest {

    private fun sizes(vararg s: Pair<Int, Int>) = s.map { VideoSize(it.first, it.second) }

    @Test
    fun `1080p is taken when offered`() {
        assertEquals(VideoSize(1920, 1080), chooseCaptureSize(sizes(3840 to 2160, 1920 to 1080, 1280 to 720)))
    }

    @Test
    fun `falls back to the largest 16 by 9 size that fits (emulator)`() {
        // The Windows emulator's back camera.
        val emu = sizes(160 to 120, 320 to 240, 640 to 480, 1280 to 720, 1856 to 1392, 176 to 144, 1024 to 768)
        assertEquals(VideoSize(1280, 720), chooseCaptureSize(emu))
    }

    @Test
    fun `then the largest size that fits, then the smallest`() {
        assertEquals(VideoSize(1440, 1080), chooseCaptureSize(sizes(1440 to 1080, 640 to 480, 4000 to 3000)))
        assertEquals(VideoSize(2560, 1440), chooseCaptureSize(sizes(3840 to 2160, 2560 to 1440)))
        assertNull(chooseCaptureSize(emptyList()))
    }

    @Test
    fun `fixed 30 fps range is preferred`() {
        val ranges = listOf(FpsRange(15, 15), FpsRange(5, 30), FpsRange(15, 30), FpsRange(30, 30), FpsRange(30, 60))
        assertEquals(FpsRange(30, 30), chooseFpsRange(ranges))
    }

    @Test
    fun `otherwise the range ending at 30 with the highest floor`() {
        assertEquals(FpsRange(24, 30), chooseFpsRange(listOf(FpsRange(7, 30), FpsRange(24, 30), FpsRange(60, 60))))
    }

    @Test
    fun `without a range ending at 30 the nearest mode is taken (SWIRL-107)`() {
        // A range containing 30, the upper bound closest to it, then the highest floor.
        assertEquals(FpsRange(24, 60), chooseFpsRange(listOf(FpsRange(15, 60), FpsRange(24, 60), FpsRange(15, 120))))
        // Else the closest upper bound by ratio; 15 and 60 are equally far, the faster one wins.
        assertEquals(FpsRange(60, 60), chooseFpsRange(listOf(FpsRange(15, 15), FpsRange(60, 60))))
        assertEquals(FpsRange(24, 24), chooseFpsRange(listOf(FpsRange(15, 15), FpsRange(24, 24), FpsRange(60, 60))))
        assertNull(chooseFpsRange(emptyList()))
    }

    @Test
    fun `plan turns on stabilization and continuous video af when available`() {
        val caps = CameraCapabilities(
            cameraId = "0",
            outputSizes = sizes(1920 to 1080),
            fpsRanges = listOf(FpsRange(30, 30)),
            videoStabilizationModes = setOf(0, VIDEO_STABILIZATION_ON),
            afModes = setOf(0, AF_CONTINUOUS_VIDEO),
            timestampSource = SensorTimestampSource.REALTIME,
            sensorOrientation = 90,
        )
        val plan = planCapture(caps)!!
        assertTrue(VIDEO_STABILIZATION_ON in plan.processing.videoStabilization)
        assertTrue(plan.continuousVideoAf)
        assertEquals(FpsRange(30, 30), plan.fpsRange)

        val bare = planCapture(caps.copy(videoStabilizationModes = setOf(0), afModes = setOf(0)))!!
        assertFalse(VIDEO_STABILIZATION_ON in bare.processing.videoStabilization)
        assertFalse(bare.continuousVideoAf)
        assertNull(planCapture(caps.copy(outputSizes = emptyList())))
    }
}
