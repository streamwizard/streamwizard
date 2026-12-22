package com.streamwizard.irl.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-403: whether a stage draws the preview, and the snapshot's label for it. */
class PreviewModeLabelTest {
    @Test
    fun `a running stage draws it`() {
        assertTrue(stageDraws(failed = false, previewOnly = false, cameraDroppedOutput = false))
        assertTrue(stageDraws(failed = false, previewOnly = true, cameraDroppedOutput = false))
        assertTrue("the main stage does not use the second output", stageDraws(failed = false, previewOnly = false, cameraDroppedOutput = true))
    }

    @Test
    fun `a failed stage or a dropped camera output - nothing draws`() {
        assertFalse(stageDraws(failed = true, previewOnly = false, cameraDroppedOutput = false))
        assertFalse(stageDraws(failed = true, previewOnly = true, cameraDroppedOutput = false))
        assertFalse(stageDraws(failed = false, previewOnly = true, cameraDroppedOutput = true))
    }

    @Test
    fun labels() {
        assertEquals("stage", previewModeLabel(stageDraws = true, hasEncoder = true))
        assertEquals("none", previewModeLabel(stageDraws = false, hasEncoder = true))
        assertEquals("camera", previewModeLabel(stageDraws = false, hasEncoder = false))
    }
}
