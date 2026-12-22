package com.streamwizard.irl.media.encoder

/**
 * The video bitrate the pipeline's encoder should have, kept across encoders (SWIRL-107/123): the
 * start bitrate of the run ([startRun]), then every target from the sender ([set]; already
 * capped by the streamer's maximum in the sender's `EncoderBitrate`, SWIRL-118). Every new
 * encoder of the run (a watchdog restart, a camera switch) starts at [latestBps], so a switch
 * neither goes back to the start bitrate nor down to the floor; it is at the floor only when the
 * sender's last target was.
 *
 * A target can come while the old encoder is stopped and the new one not yet set: the new encoder
 * must not miss it (the sender counts it as applied), so once the new encoder is the pipeline's,
 * [missedSince] gives the value to apply to it. Thread-safe.
 */
class VideoBitrateTarget {
    /** The newest bitrate asked for in this run, bps; 0 before the first run. */
    @Volatile var latestBps: Int = 0
        private set

    /** A new run starts its encoder at [bps]. */
    fun startRun(bps: Int) {
        latestBps = bps
    }

    /** A target from the sender; false (ignored) when not positive. */
    fun set(bps: Int): Boolean {
        if (bps <= 0) return false
        latestBps = bps
        return true
    }

    /**
     * After a new encoder that started at [startedAtBps] became the pipeline's encoder: the target
     * that came meanwhile, to apply to it now; null when there was none.
     */
    fun missedSince(startedAtBps: Int): Int? = latestBps.takeIf { it > 0 && it != startedAtBps }
}
