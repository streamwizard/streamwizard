package com.streamwizard.irl.net

/**
 * The video bitrate the encoder gets, from the native sender's values and the streamer's maximum
 * (SWIRL-118, §4.7). The ceiling is applied here, on the phone, because the native sender's limits
 * are fixed at `nativeCreate` and the protocol has no way to tell the ingest a new ceiling.
 *
 * The native sender is created with the highest possible maximum ([BitrateLimits.SENDER_MAX_KBPS]),
 * so it passes every ingest target through unclamped and a raised maximum works at once. Its
 * values ([onSenderTarget]) are then:
 * - **ingest targets** (absolute): the encoder gets min(target, maximum);
 * - **fallback steps** (0.5×, then 0.7× of what the sender thinks the encoder has, when the return
 *   path is silent). While the maximum holds the encoder below the sender's value, a step can land
 *   at or above the encoder's bitrate and would not cut at all. Such a decrease is applied as the
 *   same ratio to the encoder's bitrate instead. An ingest cut cannot normally look like that (its
 *   anchor is the receive rate, which is at most what the encoder sends), and if one does, the
 *   result is only a lower bitrate until the next target.
 *
 * [setMax] while live: a lower maximum cuts at once; a higher one restores up to the sender's
 * value. Every result is at least [minKbps]. Thread-safe (sender thread and main thread); each
 * call returns the encoder's new bitrate when it changed, else null.
 */
class EncoderBitrate(private val minKbps: Int, startKbps: Int, maxKbps: Int) {
    init {
        require(minKbps > 0 && maxKbps >= minKbps) { "need 0 < min <= max: $minKbps, $maxKbps" }
    }

    private var max = maxKbps
    private var sender = startKbps.coerceIn(minKbps, maxKbps)
    private var applied = sender

    /** The streamer's maximum now, kbit/s. */
    val maxKbps: Int @Synchronized get() = max

    /** What the encoder has (as far as this class decided), kbit/s. */
    val appliedKbps: Int @Synchronized get() = applied

    /** The last value from the native sender (or the start), kbit/s. */
    val senderKbps: Int @Synchronized get() = sender

    /** A native `onBitrateTarget`. */
    @Synchronized
    fun onSenderTarget(kbps: Int): Int? {
        if (kbps <= 0) return null
        val previous = sender
        sender = kbps
        val capped = cap(kbps)
        val next = if (kbps < previous && capped >= applied) {
            // A cut the ceiling would swallow: keep its ratio.
            (applied.toLong() * kbps / previous).toInt().coerceAtLeast(minKbps)
        } else {
            capped
        }
        return change(next)
    }

    /** The streamer changed the maximum. */
    @Synchronized
    fun setMax(kbps: Int): Int? {
        require(kbps >= minKbps) { "maximum below the floor: $kbps" }
        val lower = kbps < max
        max = kbps
        val next = if (lower) minOf(applied, kbps) else maxOf(applied, cap(sender))
        return change(next)
    }

    private fun cap(kbps: Int): Int = kbps.coerceAtMost(max).coerceAtLeast(minKbps)

    private fun change(next: Int): Int? {
        if (next == applied) return null
        applied = next
        return next
    }
}
