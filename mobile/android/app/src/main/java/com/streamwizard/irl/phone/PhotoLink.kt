package com.streamwizard.irl.phone

import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState

/** How large a photo may be: its short side in pixels, and its file. */
enum class PhotoSize(val shortSide: Int, val maxBytes: Int) {
    FULL_HD(1080, 250_000),
    MEDIUM(720, 120_000),
    SMALL(540, 60_000),
}

/**
 * What the stream leaves for a photo. How fast the video goes out says it best: the app measures it
 * all the time and turns it down when the connection gets worse.
 */
data class PhotoLink(
    /** False: no stream needs the connection. */
    val live: Boolean,
    /** Video bitrate now; 0: not known yet. */
    val videoKbps: Int = 0,
    /** The most the streamer lets the video use. */
    val maxKbps: Int = 0,
    /** Video waits on the phone or gets lost, or there is no connection: a photo sends nothing. */
    val struggling: Boolean = false,
) {
    val photoSize: PhotoSize
        get() = when {
            !live -> PhotoSize.FULL_HD
            videoKbps in 1 until WEAK_KBPS -> PhotoSize.SMALL
            // A streamer who keeps the video low has a good connection when it gets there.
            videoKbps >= minOf(GOOD_KBPS, maxKbps * 9 / 10) && videoKbps > 0 -> PhotoSize.FULL_HD
            else -> PhotoSize.MEDIUM
        }

    /** A tenth of the video's; null: as fast as it goes. */
    val bytesPerSecond: Int?
        get() = if (live) (videoKbps * 1_000 / 8 / 10).coerceAtLeast(MIN_BYTES_PER_SECOND) else null

    /** About a second's worth, so the photo stops soon after the stream gets in trouble. */
    val pieceBytes: Int
        get() = bytesPerSecond?.coerceAtMost(MAX_LIVE_PIECE) ?: MAX_PIECE

    private companion object {
        // First guesses, to be tuned on bad connections.
        const val GOOD_KBPS = 3_000
        const val WEAK_KBPS = 1_000
        const val MIN_BYTES_PER_SECOND = 4_000
        const val MAX_LIVE_PIECE = 16_000
        const val MAX_PIECE = 64_000
    }
}

/** Reads [PhotoLink] off the stream; remembers when video was last thrown away because it waited too long. */
class PhotoLinkWatch(private val state: () -> StreamState, private val nowMs: () -> Long) {
    private var dropped: Long? = null
    private var troubleUntilMs = 0L

    @Synchronized
    fun now(): PhotoLink {
        val s = state()
        if (s.phase != StreamPhase.STREAMING) {
            dropped = null
            return PhotoLink(live = false)
        }
        val stats = s.senderStats
        val before = dropped
        dropped = stats?.framesDroppedPacer
        if (before != null && stats != null && stats.framesDroppedPacer > before) troubleUntilMs = nowMs() + AFTER_TROUBLE_MS
        val connected = s.uplink?.state == UplinkState.CONNECTED && s.recovery == RecoveryState.NONE
        return PhotoLink(
            live = true,
            videoKbps = stats?.bitrateKbps?.toInt() ?: 0,
            maxKbps = s.maxBitrateKbps,
            struggling = !connected || (stats?.pacerQueueUs ?: 0) > MAX_WAITING_US || nowMs() < troubleUntilMs,
        )
    }

    private companion object {
        /** Video that waits longer than this on the phone means the connection is full. */
        const val MAX_WAITING_US = 100_000L
        const val AFTER_TROUBLE_MS = 3_000L
    }
}
