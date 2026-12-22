package com.streamwizard.irl.media.camera

/** The first check after a camera failure with PiP (SWIRL-347): the camera service needs a moment after a provider restart. */
const val PIP_RECOVERY_FIRST_MS = 300L

/** After each reopen (ours or anyone's), how long the main camera has to deliver frames before the next check. */
const val PIP_RECOVERY_SETTLE_MS = 1_500L

/** At most this many reopens of our own, and checks in all, per recovery. */
const val PIP_RECOVERY_RESTARTS = 3
const val PIP_RECOVERY_MAX_CHECKS = 6

/** What one recovery check does. */
enum class PipRecoveryStep { STOPPED, BACK, WAIT, RESTART, GIVE_UP }

/**
 * One check of the main camera's recovery after a camera failure with PiP:
 * - not running: nothing to recover ([PipRecoveryStep.STOPPED]);
 * - no fault and frames since the current run started: back;
 * - no fault, but the current run is not ours (the watchdog's restart, or a new start after a stop):
 *   no restart of ours on top of it, only another check after it settled ([PipRecoveryStep.WAIT]);
 * - else a reopen of our own while any are left, then give up.
 */
fun pipRecoveryStep(
    running: Boolean,
    fault: Boolean,
    framesSinceRunStart: Boolean,
    runIsOurs: Boolean,
    restartsLeft: Int,
    checksLeft: Int,
): PipRecoveryStep = when {
    !running -> PipRecoveryStep.STOPPED
    !fault && framesSinceRunStart -> PipRecoveryStep.BACK
    checksLeft <= 0 -> PipRecoveryStep.GIVE_UP
    !fault && !runIsOurs -> PipRecoveryStep.WAIT
    restartsLeft > 0 -> PipRecoveryStep.RESTART
    else -> PipRecoveryStep.GIVE_UP
}
