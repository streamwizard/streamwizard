package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-347: which cameras PiP uses, and what heat leaves of it. */
class PipPolicyTest {
    // S21+ / S24 Ultra: 0 back, 1 and 3 front, 2 back (tele) in no pair.
    private val cameras = listOf("0" to Facing.BACK, "1" to Facing.FRONT, "2" to Facing.BACK, "3" to Facing.FRONT)

    @Test
    fun `the probed phones pair the main back with the first front`() {
        val a = choosePipPair(listOf(listOf("0", "1"), listOf("0", "3")), cameras)
        assertEquals(PipAvailability(PipPair("0", "1"), null), a)
    }

    @Test
    fun `a pair without the first front camera takes another front`() {
        assertEquals(PipPair("0", "3"), choosePipPair(listOf(listOf("0", "3")), cameras).pair)
    }

    @Test
    fun `no pairs, below API 30, or no back-front pair greys PiP out`() {
        val noPair = PipAvailability(null, PipAvailability.NO_PAIR)
        assertEquals(noPair, choosePipPair(null, cameras))
        assertEquals(noPair, choosePipPair(emptyList(), cameras))
        assertEquals(noPair, choosePipPair(listOf(listOf("1", "3"), listOf("2", "1")), cameras))
        assertEquals(noPair, choosePipPair(listOf(listOf("0", "1")), listOf("1" to Facing.FRONT)))
    }

    @Test
    fun `PiP needs 30 fps and at most 1080p`() {
        assertNull(pipFormatReason(30, VideoSize(1920, 1080)))
        assertNull(pipFormatReason(30, VideoSize(1280, 720)))
        assertEquals("Picture-in-picture needs 30 fps", pipFormatReason(60, VideoSize(1280, 720)))
        assertEquals("Picture-in-picture needs 1080p or less", pipFormatReason(30, VideoSize(3840, 2160)))
    }

    @Test
    fun `the small camera plans at 720p`() {
        val caps = CameraCapabilities(
            "1", listOf(VideoSize(1920, 1080), VideoSize(1280, 720), VideoSize(640, 480)), listOf(FpsRange(15, 15), FpsRange(30, 30)),
            emptySet(), emptySet(), SensorTimestampSource.REALTIME, 270, Facing.FRONT,
        )
        val plan = planCapture(caps, 30, PIP_TARGET_SIZE)!!
        assertEquals(VideoSize(1280, 720), plan.size)
        assertEquals(FpsRange(30, 30), plan.fpsRange)
    }
}
