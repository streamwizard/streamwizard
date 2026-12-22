package com.streamwizard.irl.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SWIRL-373: the bypass state the pipeline drives, step by step as the pipeline calls it. A
 * "restart" is what [CameraEncodePipeline.restartVideoLocked] does to it: stop, then start.
 */
class GlBypassStateTest {
    private val upright = GlBypassInputs(switchOn = true, pip = false, overlay = false, streamDegrees = 0)
    private val turned = upright.copy(streamDegrees = 180)
    private val s = GlBypassState()
    private var restarts = 0
    private var fed = false

    private fun restart(i: GlBypassInputs) {
        restarts++
        s.stopped()
        s.start(i)
    }

    /** As applyVideoEncoding(true). */
    private fun goLive(i: GlBypassInputs, staged: Boolean = !s.bypassed): GoLiveVideo {
        val action = s.goLive(staged, i)
        fed = true
        if (action != GoLiveVideo.KEEP) restart(i)
        return action
    }

    /** As checkStageForRotation -> restartIfStageNeeded. */
    private fun turn(i: GlBypassInputs) {
        if (s.restartForStage(fed, i)) restart(i)
    }

    /** As applyVideoEncoding(false). */
    private fun stopStream() {
        fed = false
        s.streamEnded()
    }

    /** As switchCamera on a run without a stage (a new encoder), or a seamless one with it. */
    private fun cameraSwitch(i: GlBypassInputs) {
        if (!s.bypassed) return // the stage keeps the encoder (SWIRL-293)
        s.encoderSwitch(fed)
        restart(i)
    }

    @Test
    fun `live turn - one restart with the stage, kept until the stream ends, next stream bypasses again`() {
        s.start(upright)
        assertTrue(s.bypassed)
        assertEquals(GoLiveVideo.KEEP, goLive(upright))
        assertEquals(0, restarts)

        turn(turned)
        assertEquals("exactly one restart", 1, restarts)
        assertFalse(s.bypassed)
        assertTrue(s.stageKept)
        turn(turned) // the same turn seen again
        turn(upright) // turned back
        assertEquals("no restart for a staged run", 1, restarts)

        restart(upright) // a watchdog or other restart at 0 degrees
        assertFalse("stays staged in this stream", s.bypassed)

        stopStream()
        assertFalse(s.stageKept)
        val before = restarts
        assertEquals(GoLiveVideo.RESTART_BYPASSED, goLive(upright))
        assertTrue("the next stream bypasses again", s.bypassed)
        assertEquals(before + 1, restarts)
    }

    @Test
    fun `turn while offline - no restart`() {
        s.start(upright)
        turn(turned)
        assertEquals(0, restarts)
        assertTrue(s.bypassed)
    }

    @Test
    fun `Go Live turned - restart with the stage and keep it, no loop`() {
        s.start(upright)
        assertEquals(GoLiveVideo.RESTART_WITH_STAGE, goLive(turned))
        assertFalse(s.bypassed)
        assertTrue(s.stageKept)
        assertEquals("the restarted run fits: nothing more", GoLiveVideo.KEEP, s.goLive(staged = true, turned))
        assertEquals("even at 0 again: kept", GoLiveVideo.KEEP, s.goLive(staged = true, upright))
        assertEquals(1, restarts)
    }

    @Test
    fun `Go Live on a staged run that fits bypass - one restart to bypass, then nothing`() {
        s.start(turned) // the preview started on the other side
        assertFalse(s.bypassed)
        assertEquals(GoLiveVideo.RESTART_BYPASSED, goLive(upright))
        assertTrue(s.bypassed)
        assertEquals(GoLiveVideo.KEEP, s.goLive(staged = false, upright))
        assertEquals(1, restarts)
    }

    @Test
    fun `Go Live on a run whose stage failed to start - no restart`() {
        s.start(turned)
        assertEquals(GoLiveVideo.KEEP, goLive(upright, staged = false))
    }

    @Test
    fun `live camera switch on a bypassed run - one restart with the stage, the next switch is seamless`() {
        s.start(upright)
        goLive(upright)
        cameraSwitch(upright)
        assertEquals(1, restarts)
        assertFalse(s.bypassed)
        assertTrue(s.stageKept)
        cameraSwitch(upright)
        assertEquals("seamless: no restart", 1, restarts)
    }

    @Test
    fun `camera switch while offline - stays bypassed`() {
        s.start(upright)
        cameraSwitch(upright)
        assertTrue(s.bypassed)
        assertFalse(s.stageKept)
    }

    @Test
    fun `Go Live on a staged run that needs it - no restart, the stage is kept until the stream ends`() {
        s.start(turned)
        assertEquals(GoLiveVideo.KEEP, goLive(turned))
        assertTrue(s.stageKept)
        restart(upright) // a watchdog restart while live, the phone upright again: still staged
        assertFalse(s.bypassed)
        assertEquals(1, restarts)
    }

    @Test
    fun `developer switch off - never bypasses, never restarts at Go Live`() {
        val off = upright.copy(switchOn = false)
        s.start(off)
        assertEquals(GoLiveVideo.KEEP, goLive(off))
        assertEquals(0, restarts)
    }
}
