package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraMirrorTest {

    @Test
    fun `the stream is never mirrored`() {
        assertEquals(MIRROR_MODE_NONE, encoderMirrorMode(33))
        assertEquals(MIRROR_MODE_NONE, encoderMirrorMode(36))
        assertNull("no API: MediaCodec is not mirrored by default", encoderMirrorMode(32))
    }

    @Test
    fun `API 33 and up mirror the front preview per the setting, the back one never`() {
        assertEquals(MIRROR_MODE_H, previewMirrorMode(36, front = true, mirrorWanted = true))
        assertEquals(MIRROR_MODE_NONE, previewMirrorMode(36, front = true, mirrorWanted = false))
        assertEquals(MIRROR_MODE_NONE, previewMirrorMode(37, front = false, mirrorWanted = true))
        assertEquals(MIRROR_MODE_H, previewMirrorMode(34, front = true, mirrorWanted = true))
        assertEquals(MIRROR_MODE_NONE, previewMirrorMode(33, front = true, mirrorWanted = false))
    }

    @Test
    fun `below API 33 the system decides`() {
        assertNull(previewMirrorMode(32, front = true, mirrorWanted = true))
        assertEquals(MirrorSupport.SYSTEM, MirrorSupport.of(29))
        assertEquals(MirrorSupport.UNSHARED_ONLY, MirrorSupport.of(33))
        assertEquals(MirrorSupport.FULL, MirrorSupport.of(36))
    }

    @Test
    fun `only a front preview that really got MIRROR_MODE_NONE is upside down`() {
        assertTrue("S24: front, mirror off, API 36", previewUpsideDown(36, front = true, sensorOrientation = 270, appliedMode = MIRROR_MODE_NONE))
        assertFalse("mirror on", previewUpsideDown(36, front = true, sensorOrientation = 270, appliedMode = MIRROR_MODE_H))
        assertFalse("back camera", previewUpsideDown(36, front = false, sensorOrientation = 270, appliedMode = MIRROR_MODE_NONE))
        assertTrue("API 33", previewUpsideDown(33, front = true, sensorOrientation = 270, appliedMode = MIRROR_MODE_NONE))
        assertTrue("sensor 90", previewUpsideDown(36, front = true, sensorOrientation = 90, appliedMode = MIRROR_MODE_NONE))
        assertFalse("sensor 0: the flip stays left-right", previewUpsideDown(36, front = true, sensorOrientation = 0, appliedMode = MIRROR_MODE_NONE))
    }

    @Test
    fun `without an applied mode the output's mirrored default decides`() {
        assertFalse("rejected: mirrored default", previewUpsideDown(36, front = true, sensorOrientation = 270, appliedMode = null))
        assertFalse("below 33: the system mirrors", previewUpsideDown(32, front = true, sensorOrientation = 270, appliedMode = null))
    }
}
