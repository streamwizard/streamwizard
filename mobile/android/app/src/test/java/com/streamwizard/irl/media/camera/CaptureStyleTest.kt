package com.streamwizard.irl.media.camera

import android.hardware.camera2.CameraDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-347: PiP runs both cameras plainly; without PiP the set-up stays as it was. */
class CaptureStyleTest {
    @Test
    fun `without PiP - record template, use case, session parameters, stabilisation`() {
        val s = CaptureStyle.of(pip = false)
        assertEquals(CameraDevice.TEMPLATE_RECORD, s.template)
        assertTrue(s.streamUseCase && s.sessionParameters && s.processing)
    }

    @Test
    fun `with PiP - preview template and nothing else`() {
        val s = CaptureStyle.of(pip = true)
        assertEquals(CameraDevice.TEMPLATE_PREVIEW, s.template)
        assertFalse(s.streamUseCase || s.sessionParameters || s.processing)
        assertEquals(
            "template PREVIEW, use case DEFAULT, session parameters false, stabilisation/NR false",
            s.toString(),
        )
    }

    @Test
    fun `SWIRL-357 plain switch - PiP set-up without PiP, other switches ignored`() {
        assertEquals(CaptureStyle.PIP, CaptureStyle.of(pip = false, power = CameraPower(pipTry = PipTry.PLAIN, liveHdrOff = true)))
        assertEquals(CaptureStyle.NORMAL, CaptureStyle.of(pip = false, power = CameraPower(pipTry = PipTry.SESSION)))
    }
}
