package com.streamwizard.irl.media.camera

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Focus/exposure of one [Camera2VideoSource] (SWIRL-109): [request] from any thread, coalesced
 * like the zoom (a slider sends many), [take] on the camera thread. A new tap is never lost to
 * coalescing: it sends its AF trigger with the newest request.
 *
 * A long press locks AE only after [AE_LOCK_DELAY_MS] at the point: locked at once, AE would hold
 * the exposure from before it metered there.
 */
class FocusExposureRequests {
    @Volatile private var requested = FocusExposure()
    private val tap = AtomicBoolean(false)
    private val posted = AtomicBoolean(false)

    // Camera thread only.
    /** What the request carries ([buildCaptureRequest]); output-frame coordinates. */
    var applied: FocusExposure = FocusExposure()
        private set
    private var lockPending = false

    /** Any thread. True: the caller posts [take] to the camera thread (none is waiting yet). */
    fun request(fe: FocusExposure, newTap: Boolean): Boolean {
        requested = fe
        if (newTap) tap.set(true)
        return posted.compareAndSet(false, true)
    }

    /**
     * Camera thread: takes the newest request and returns the AF triggers to send once with it
     * (a new tap: cancel, then start; back to auto: cancel). Never in the repeating request.
     * [afPoint]: the camera scans at a point ([CameraPlan.afPointUsable]); else no triggers.
     */
    fun take(afPoint: Boolean): List<Int> {
        posted.set(false)
        // The tap before the request: a tap that lands in between is taken again next time, never lost.
        val newTap = tap.getAndSet(false)
        val next = requested
        val previous = applied
        if (newTap && next.mode == FocusMode.LOCKED) armLock()
        if (next.mode != FocusMode.LOCKED) lockPending = false
        applied = if (lockPending) next.copy(mode = FocusMode.POINT) else next
        if (!afPoint) return emptyList()
        return when {
            next.mode == FocusMode.AUTO && previous.mode != FocusMode.AUTO -> listOf(AF_TRIGGER_CANCEL)
            newTap && next.mode != FocusMode.AUTO -> listOf(AF_TRIGGER_CANCEL, AF_TRIGGER_START)
            else -> emptyList()
        }
    }

    /**
     * Camera thread, a new capture session (restart, preview rebuild): its AF starts over, so a
     * point scans again (cancel, start) and a lock waits for AE again ([waitingForLock]).
     */
    fun newSession(afPoint: Boolean): List<Int> {
        if (applied.mode == FocusMode.AUTO) return emptyList()
        if (applied.mode == FocusMode.LOCKED || lockPending) {
            armLock()
            applied = applied.copy(mode = FocusMode.POINT)
        }
        return if (afPoint) listOf(AF_TRIGGER_CANCEL, AF_TRIGGER_START) else emptyList()
    }

    /** An AE lock waits: the caller posts [lockNow] with [lockToken] after [AE_LOCK_DELAY_MS]. */
    val waitingForLock: Boolean get() = lockPending

    /** Identifies the latest wait: an older delayed [lockNow] does nothing. */
    var lockToken: Int = 0
        private set

    /** Camera thread: the delayed AE lock; false when a newer request or session replaced it. */
    fun lockNow(token: Int): Boolean {
        if (!lockPending || token != lockToken || posted.get()) return false
        lockPending = false
        applied = applied.copy(mode = FocusMode.LOCKED)
        return true
    }

    private fun armLock() {
        lockPending = true
        lockToken++
    }

    companion object {
        /** Time for AE (and the AF scan) to settle at the point before the long-press lock. */
        const val AE_LOCK_DELAY_MS = 500L
    }
}
