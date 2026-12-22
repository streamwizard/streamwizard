package com.streamwizard.irl.media.camera

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-347: the main camera's recovery after a camera failure with PiP. */
class PipRecoveryTest {
    private fun step(
        running: Boolean = true,
        fault: Boolean = false,
        frames: Boolean = false,
        ours: Boolean = true,
        restartsLeft: Int = PIP_RECOVERY_RESTARTS,
        checksLeft: Int = PIP_RECOVERY_MAX_CHECKS,
    ) = pipRecoveryStep(running, fault, frames, ours, restartsLeft, checksLeft)

    @Test
    fun `the failed run is reopened`() {
        assertEquals(PipRecoveryStep.RESTART, step(fault = true))
    }

    @Test
    fun `back only once frames came, not just without a fault`() {
        assertEquals(PipRecoveryStep.BACK, step(frames = true))
        assertEquals("our reopen sent nothing: again", PipRecoveryStep.RESTART, step(frames = false))
    }

    @Test
    fun `a run restarted by someone else is not restarted on top, only waited for`() {
        assertEquals(PipRecoveryStep.WAIT, step(ours = false))
        assertEquals(PipRecoveryStep.BACK, step(ours = false, frames = true))
        assertEquals("but a fault in it still counts", PipRecoveryStep.RESTART, step(ours = false, fault = true))
    }

    @Test
    fun `a stopped pipeline ends it, and it gives up when out of reopens or checks`() {
        assertEquals(PipRecoveryStep.STOPPED, step(running = false, fault = true))
        assertEquals(PipRecoveryStep.GIVE_UP, step(fault = true, restartsLeft = 0))
        assertEquals(PipRecoveryStep.GIVE_UP, step(ours = false, checksLeft = 0))
    }
}
