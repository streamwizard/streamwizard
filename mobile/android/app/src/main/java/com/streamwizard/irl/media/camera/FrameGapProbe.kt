package com.streamwizard.irl.media.camera

/**
 * SWIRL-357 spike: the longest gap between a camera's exposures in the [windowUs] after a PiP
 * toggle at [startUs], logged once ([log]) by the first exposure after the window. [lastUs]: the
 * exposure before the toggle, so a gap that starts at the toggle counts. Capture clock µs; one
 * camera thread calls [onFrame].
 */
class FrameGapProbe(
    private val label: String,
    private val startUs: Long,
    private var lastUs: Long?,
    private val windowUs: Long = WINDOW_US,
    private val log: (String) -> Unit,
) {
    private var maxGapUs = 0L
    private var frames = 0

    /** An exposure started at [nowUs]. True: the window is over and the line is logged (drop the probe). */
    fun onFrame(nowUs: Long): Boolean {
        lastUs?.let { maxGapUs = maxOf(maxGapUs, nowUs - it) }
        lastUs = nowUs
        frames++
        if (nowUs - startUs < windowUs) return false
        log("$label: longest main frame gap ${maxGapUs / 1_000} ms ($frames frames in ${(nowUs - startUs) / 1_000} ms after the toggle)")
        return true
    }

    companion object {
        /** Front open (≤2 s) + its session (≤2 s) + a main session swap (≤2 s). */
        const val WINDOW_US = 6_000_000L
    }
}
