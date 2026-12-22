package com.streamwizard.irl.media

/**
 * Rolling frame rate and bitrate over the last [windowUs] of capture time. Config frames count
 * towards neither (they are a few dozen bytes and not pictures).
 */
class RollingRate(private val windowUs: Long = 1_000_000) {
    private val ts = ArrayDeque<Long>()
    private val sizes = ArrayDeque<Int>()
    private var bytesInWindow = 0L

    fun add(captureTsUs: Long, sizeBytes: Int) {
        ts.addLast(captureTsUs)
        sizes.addLast(sizeBytes)
        bytesInWindow += sizeBytes
        val cutoff = captureTsUs - windowUs
        while (ts.isNotEmpty() && ts.first() <= cutoff) {
            ts.removeFirst()
            bytesInWindow -= sizes.removeFirst()
        }
    }

    /**
     * Frames per second: frame intervals in the window over their span. Counting frames over the
     * window length would include both fence posts (31 frames span < 1 s at 30 fps).
     */
    val fps: Double
        get() {
            val span = spanUs() ?: return 0.0
            return (ts.size - 1) * 1_000_000.0 / span
        }

    /** Bits per second: bytes after the first frame in the window over the same span. */
    val bitrateBps: Long
        get() {
            val span = spanUs() ?: return 0L
            return (bytesInWindow - sizes.first()) * 8 * 1_000_000 / span
        }

    private fun spanUs(): Long? =
        if (ts.size < 2) null else (ts.last() - ts.first()).takeIf { it > 0 }
}

/**
 * Counters for the encoded video stream (audio frames are ignored); [snapshot] is safe from any thread.
 *
 * Also tracks the gaps between consecutive pictures' capture timestamps (SWIRL-98): a preview
 * attach/detach that reconfigures the camera session shows up as one long gap.
 */
class FrameStats(windowUs: Long = 1_000_000, private val longGapUs: Long = LONG_GAP_US) : EncodedFrameSink {
    private val rate = RollingRate(windowUs)
    private var frames = 0L
    private var keyframes = 0L
    private var configs = 0L
    private var bytes = 0L
    private var lastKeyTsUs: Long? = null
    private var lastTsUs: Long? = null
    private var maxGapUs = 0L
    private var longGaps = 0L

    data class Snapshot(
        val frames: Long,
        val keyframes: Long,
        val configs: Long,
        val bytes: Long,
        val fps: Double,
        val bitrateBps: Long,
        val lastKeyframeTsUs: Long?,
        val lastFrameTsUs: Long?,
        /** Longest capture-time gap between two consecutive pictures (0 before the second). */
        val maxFrameGapUs: Long = 0,
        /** Gaps of at least [LONG_GAP_US] (about three frame intervals at 30 fps). */
        val longFrameGaps: Long = 0,
    )

    @Synchronized
    override fun onFrame(frame: EncodedFrame) {
        if (frame.type.isAudio) return
        bytes += frame.size
        when (frame.type) {
            FrameType.CONFIG -> {
                configs++
                return
            }
            FrameType.KEY -> {
                keyframes++
                lastKeyTsUs = frame.captureTsUs
            }
            FrameType.DELTA -> Unit
            FrameType.AUDIO, FrameType.AUDIO_CONFIG -> return
        }
        frames++
        lastTsUs?.let { previous ->
            val gap = frame.captureTsUs - previous
            if (gap > maxGapUs) maxGapUs = gap
            if (gap >= longGapUs) longGaps++
        }
        lastTsUs = frame.captureTsUs
        rate.add(frame.captureTsUs, frame.size)
    }

    @Synchronized
    fun snapshot() =
        Snapshot(frames, keyframes, configs, bytes, rate.fps, rate.bitrateBps, lastKeyTsUs, lastTsUs, maxGapUs, longGaps)

    companion object {
        const val LONG_GAP_US = 100_000L
    }
}
