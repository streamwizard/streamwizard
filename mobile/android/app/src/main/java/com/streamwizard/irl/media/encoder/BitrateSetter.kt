package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.FrameType
import kotlin.math.abs

/**
 * Hands video bitrate changes to the codec thread without a stall (SWIRL-38). Targets can come
 * about 10 times a second (`FEEDBACK` every 100 ms):
 *
 * - A value equal to the latest one asked for (applied or still pending) is a no-op.
 * - At most one task is posted at a time and it applies the newest value, so a burst of changes
 *   coalesces to the latest instead of queueing up on the handler.
 * - [apply] only calls `setParameters`: nothing reconfigures or restarts the codec.
 *
 * [set] is safe from any thread; [post] runs the task on the codec thread, which must be the only
 * thread that calls back into this object's task. [onApplied] runs there after a successful
 * [apply].
 */
class BitrateSetter(
    initialBps: Int,
    private val post: (Runnable) -> Boolean,
    private val apply: (Int) -> Boolean,
    private val clockUs: () -> Long,
    private val onApplied: (Applied) -> Unit = {},
) {
    /** One change the codec took: from, to, when it was asked for and applied (capture clock). */
    data class Applied(
        val fromBps: Int,
        val toBps: Int,
        val requestedAtUs: Long,
        val appliedAtUs: Long,
        /** Values asked for after [requestedAtUs] that this one replaced before it was applied. */
        val coalesced: Int,
    )

    private val lock = Any()

    // Guarded by lock.
    private var requested = initialBps
    private var pending: Int? = null
    private var pendingSinceUs = 0L
    private var coalesced = 0
    private var posted = false

    /** What the codec has (written on the codec thread only). */
    @Volatile
    var appliedBps: Int = initialBps
        private set

    /** The latest value asked for: what the codec has once the pending task ran. */
    val requestedBps: Int get() = synchronized(lock) { requested }

    /** Changes replaced by a newer value before they were applied. */
    @Volatile
    var coalescedTotal: Long = 0
        private set

    fun set(bps: Int) {
        synchronized(lock) {
            if (bps == requested) return
            requested = bps
            if (pending == null) {
                pendingSinceUs = clockUs()
                coalesced = 0
            } else {
                coalesced++
                coalescedTotal++
            }
            pending = bps
            if (posted) return
            posted = true
        }
        if (!post(Runnable(::drain))) {
            // The codec thread is gone (stopping): nothing to apply any more.
            synchronized(lock) {
                posted = false
                pending = null
                requested = appliedBps
            }
        }
    }

    /** Codec thread: applies the newest pending value. */
    private fun drain() {
        val bps: Int
        val since: Long
        val replaced: Int
        synchronized(lock) {
            posted = false
            bps = pending ?: return
            pending = null
            since = pendingSinceUs
            replaced = coalesced
        }
        val from = appliedBps
        if (bps == from) return // asked for X, then back to what the codec has
        if (!apply(bps)) {
            // The codec kept its rate: the same value asked for again must not be a no-op
            // (SWIRL-445). A newer value already pending stays what was asked for.
            synchronized(lock) { if (pending == null) requested = appliedBps }
            return
        }
        appliedBps = bps
        onApplied(Applied(from, bps, since, clockUs(), replaced))
    }
}

/**
 * Whether a bitrate change is logged at info level: a change of at least 10 % (cuts and fallback
 * steps, the ones whose reaction time matters), or the first change after [INFO_INTERVAL_US]
 * without an info line. Everything else goes to debug, so 10 small growth steps a second do not
 * flood logcat at info.
 */
fun bitrateChangeIsInfo(fromBps: Int, toBps: Int, nowUs: Long, lastInfoUs: Long?): Boolean =
    abs(toBps.toLong() - fromBps) * 10 >= fromBps.toLong() ||
        lastInfoUs == null ||
        nowUs - lastInfoUs >= INFO_INTERVAL_US

const val INFO_INTERVAL_US = 1_000_000L

/**
 * Measures how long the encoder takes to follow a bitrate change, from its own output (codec
 * thread only). After [arm] (the `setParameters` time on the capture clock), delta frames captured
 * from then on fill a window of [windowFrames] frames (about 100 ms at 30 fps); the reaction is
 * the capture time of the window's second frame (the first one its rate counts) minus the change
 * time, at the first window whose rate is within [tolerance] of the target (at most
 * `target × (1 + tolerance)` after a cut, at least `target × (1 − tolerance)` after a raise).
 * Keyframes and config frames are skipped (a keyframe is several times a delta frame). Gives up
 * after [timeoutUs].
 */
class BitrateReaction(
    private val windowFrames: Int = 4,
    private val tolerance: Double = 0.2,
    private val timeoutUs: Long = 3_000_000,
) {
    private var armed = false
    private var fromBps = 0
    private var toBps = 0
    private var atUs = 0L
    private val ts = ArrayDeque<Long>()
    private val sizes = ArrayDeque<Int>()

    fun arm(fromBps: Int, toBps: Int, atUs: Long) {
        this.fromBps = fromBps
        this.toBps = toBps
        this.atUs = atUs
        ts.clear()
        sizes.clear()
        armed = true
    }

    /** One encoder output frame. Returns the log line once the target is reached or given up. */
    fun onFrame(type: FrameType, captureTsUs: Long, sizeBytes: Int): String? {
        if (!armed || type != FrameType.DELTA || captureTsUs < atUs) return null
        ts.addLast(captureTsUs)
        sizes.addLast(sizeBytes)
        if (ts.size > windowFrames) {
            ts.removeFirst()
            sizes.removeFirst()
        }
        val rate = rateBps()
        if (rate != null && ts.size == windowFrames) {
            val reached = if (toBps < fromBps) rate <= toBps * (1 + tolerance) else rate >= toBps * (1 - tolerance)
            if (reached) {
                armed = false
                return "bitrate reaction $fromBps -> $toBps bps: ${(ts.elementAt(1) - atUs) / 1_000} ms " +
                    "(${rate / 1_000} kbit/s over $windowFrames frames, change at capture clock $atUs us)"
            }
        }
        if (captureTsUs - atUs >= timeoutUs) {
            armed = false
            return "bitrate reaction $fromBps -> $toBps bps: not within ${(tolerance * 100).toInt()} % after " +
                "${timeoutUs / 1_000} ms (${rate?.let { "${it / 1_000} kbit/s" } ?: "no rate"}, change at capture clock $atUs us)"
        }
        return null
    }

    /** Bits per second of the window: bytes after its first frame over its span. */
    private fun rateBps(): Long? {
        if (ts.size < 2) return null
        val span = ts.last() - ts.first()
        if (span <= 0) return null
        return (sizes.sum() - sizes.first()).toLong() * 8 * 1_000_000 / span
    }
}
