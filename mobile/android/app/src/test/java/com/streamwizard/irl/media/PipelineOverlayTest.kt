package com.streamwizard.irl.media

import com.streamwizard.irl.media.camera.VideoSize
import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-358: why the overlay left the stream is told once per pipeline run and overlay. */
class PipelineOverlayTest {
    private val errors = mutableListOf<String?>()
    private val overlay = PipelineOverlay { errors += it }

    @Test
    fun `a repeated fault is told once per run, again after a stop or another overlay`() {
        overlay.tell("Overlay left the stream: draw 0x505")
        overlay.tell("Overlay left the stream: draw 0x505")
        assertEquals(1, errors.size)
        overlay.stopped()
        overlay.tell("Overlay left the stream: draw 0x505")
        assertEquals(2, errors.size)
        overlay.changed(VideoSize(1280, 720))
        assertEquals(VideoSize(1280, 720), overlay.wanted)
        overlay.tell("Overlay not in the stream: the video stage did not start")
        assertEquals(3, errors.size)
    }
}
