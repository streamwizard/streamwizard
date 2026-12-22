package com.streamwizard.irl.net

import com.streamwizard.irl.settings.MaxVideoBitrate

/**
 * Video bitrate limits of the native sender (architecture §4.7, SWIRL-38), in kbit/s like
 * `FEEDBACK`. The ingest decides the bitrate; the app starts the encoder at [START_KBPS] (at most
 * the streamer's maximum), passes these limits to the native sender (which clamps every target
 * and runs the local fallback) and applies the streamer's maximum on the phone ([EncoderBitrate]).
 *
 * [maxKbps] is the highest maximum the streamer can choose ([SENDER_MAX_KBPS]), not the one now
 * chosen (SWIRL-118): the native limits are fixed when the sender is created, and a lower ceiling
 * there would hide ingest targets between it and a maximum raised during the stream.
 */
data class BitrateLimits(
    val minKbps: Int = MIN_KBPS,
    val maxKbps: Int = SENDER_MAX_KBPS,
) {
    init {
        require(minKbps in 1..maxKbps) { "need 0 < min <= max: $minKbps, $maxKbps" }
    }

    fun clamp(kbps: Int): Int = kbps.coerceIn(minKbps, maxKbps)

    companion object {
        /** Start of every stream (§4.7): no freeze on a link that only carries 2 Mbit/s. */
        const val START_KBPS = 2_500

        /**
         * Floor for targets and fallback steps: the ingest's lowest target. Its usual floor is
         * 500 kbit/s; it goes below only while the queue stands at 500 (SWIRL-492: video, audio and
         * headers at 500 fill a 700 kbit/s uplink). Builds before SWIRL-492 clamp at 500.
         */
        const val MIN_KBPS = 200

        /** The native sender's ceiling: the highest streamer maximum. */
        val SENDER_MAX_KBPS: Int = MaxVideoBitrate.HIGHEST_KBPS

        /** The streamer's maximum until they choose one (SWIRL-118). */
        const val DEFAULT_STREAMER_MAX_KBPS = MaxVideoBitrate.DEFAULT_KBPS

        /** The start bitrate of a stream under the streamer's maximum [maxKbps]. */
        fun startKbps(maxKbps: Int): Int = minOf(START_KBPS, maxKbps)
    }
}

/** `stats[39]`: where the bitrate now applied came from (`crates/phone-ffi/README.md`). */
enum class BitrateSource(val wireValue: Long, val label: String) {
    NONE(0, "none yet"),
    INGEST(1, "ingest"),
    FALLBACK(2, "fallback"),

    /** Held down by the per-link limits (SWIRL-37, [WhenAlone.KEEP_LIMIT]). */
    LINK_LIMIT(3, "link limit"),
    ;

    companion object {
        fun fromNative(value: Long): BitrateSource = entries.firstOrNull { it.wireValue == value } ?: NONE
    }
}
