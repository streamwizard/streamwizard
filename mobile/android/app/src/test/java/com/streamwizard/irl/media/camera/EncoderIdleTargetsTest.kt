package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-373: what the camera's requests target while the encoder idles (before live). */
class EncoderIdleTargetsTest {
    private val encoder = "encoder"
    private val preview = "preview"

    @Test
    fun `fed - encoder and preview`() {
        assertEquals(listOf(encoder, preview), requestTargets(encoder, preview, encoderIdle = false))
        assertEquals(listOf(encoder), requestTargets(encoder, null, encoderIdle = false))
    }

    @Test
    fun `idle with a preview - the preview alone, the encoder gets no frames`() {
        assertEquals(listOf(preview), requestTargets(encoder, preview, encoderIdle = true))
    }

    @Test
    fun `idle without a preview - the encoder stays in, a request is never empty`() {
        assertEquals(listOf(encoder), requestTargets(encoder, null, encoderIdle = true))
    }

    @Test
    fun `preview only (no encoder) - the preview`() {
        assertEquals(listOf(preview), requestTargets(null, preview, encoderIdle = true))
        assertEquals(listOf(preview), requestTargets<String>(null, preview, encoderIdle = false))
    }
}
