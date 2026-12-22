package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StreamUseCaseTest {
    private val videoRecord = 3L // CameraMetadata.SCALER_AVAILABLE_STREAM_USE_CASES_VIDEO_RECORD

    @Test
    fun `VIDEO_RECORD on API 33+ when the camera lists it`() {
        assertEquals(videoRecord, encoderStreamUseCase(33, longArrayOf(0, 1, 2, 3), rejected = false))
    }

    @Test
    fun `default when not listed, below API 33, unknown or rejected`() {
        assertNull(encoderStreamUseCase(34, longArrayOf(0, 1, 2), rejected = false))
        assertNull(encoderStreamUseCase(32, longArrayOf(0, 3), rejected = false))
        assertNull(encoderStreamUseCase(34, null, rejected = false))
        assertNull(encoderStreamUseCase(34, longArrayOf(3), rejected = true))
    }
}
