package com.streamwizard.irl.power

import com.streamwizard.irl.media.PtsClock
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLongArray
import java.util.concurrent.atomic.AtomicReference

/** One pipeline counter of the SWIRL-476 `cnt` line; [key] is its name there (a rate per second). */
enum class PipeCount(val key: String) {
    CAMERA_FRAMES("cam_fps"),
    GL_FRAMES("gl_fps"),
    VIDEO_FRAMES("venc_fps"),
    VIDEO_BYTES("venc_Bps"),
    AUDIO_FRAMES("aenc_fps"),
    JNI_VIDEO("jni_v"),
    JNI_AUDIO("jni_a"),
    DIRECT_ALLOCS("dalloc"),
    MERGE_TICKS("merge"),
    BITRATE_SETS("br_set"),
    KEYFRAME_REQUESTS("kf_req"),
    OVERLAY_REPAINTS("ov_paint"),
    OVERLAY_SKIPS("ov_skip"),

    /** SWIRL-477: cellular network requests by [com.streamwizard.irl.net.CellularOnDemand]. */
    CELLULAR_REQUESTS("cell_req"),
}

/**
 * The pipeline's counters (SWIRL-476): an [add] is one atomic add on a fixed array, no allocation,
 * in every build; only debug builds read them ([PipePowerReadout]).
 */
object PipePowerCounters {
    private val counts = AtomicLongArray(PipeCount.entries.size)

    // Encoder latency samples (µs) of the current interval: one writer (the encoder thread), one reader.
    private const val LATENCY_CAP = 1024
    private val samples = IntArray(LATENCY_CAP)
    private val latencyN = AtomicInteger()

    /** The pts clock the latest latency sample was measured on (null: undecided, no sample). */
    @Volatile var latencyClock: PtsClock? = null
        private set

    private val sender = AtomicReference<(() -> Map<String, Long>)?>()

    /** The running sender's cumulative counters, printed as rates on the `snd` line; null without a sender. */
    var senderSnapshot: (() -> Map<String, Long>)?
        get() = sender.get()
        set(value) = sender.set(value)

    /** Clears [senderSnapshot] only while it is still [hook] (a newer sender may have set its own). */
    fun clearSenderSnapshot(hook: () -> Map<String, Long>) {
        sender.compareAndSet(hook, null)
    }

    fun add(c: PipeCount, n: Long = 1) {
        counts.addAndGet(c.ordinal, n)
    }

    /** One encoded video frame of [bytes]; [latencyUs] counts only once the encoder's pts clock is known. */
    fun videoFrame(bytes: Int, latencyUs: Long, clock: PtsClock?) {
        add(PipeCount.VIDEO_FRAMES)
        add(PipeCount.VIDEO_BYTES, bytes.toLong())
        if (clock == null) return
        latencyClock = clock
        // shortcut: past LATENCY_CAP samples per interval (>100 fps) the rest is dropped from the percentiles
        // Capped: nothing drains the index in release builds. A drain in between makes the CAS fail (sample dropped).
        val i = latencyN.get()
        if (i < LATENCY_CAP && latencyN.compareAndSet(i, i + 1)) samples[i] = latencyUs.coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
    }

    /** All counters into [out] (size [PipeCount] entries). */
    fun snapshot(out: LongArray) {
        for (i in out.indices) out[i] = counts.get(i)
    }

    /**
     * The interval's latency samples into [out] (sorted), and starts a new interval; returns how many.
     * A sample written while this copies may be lost or land in the next interval.
     */
    fun drainLatency(out: IntArray): Int {
        val n = latencyN.getAndSet(0).coerceIn(0, minOf(LATENCY_CAP, out.size))
        System.arraycopy(samples, 0, out, 0, n)
        out.sort(0, n)
        return n
    }
}

/** [p] percentile (0..100) of the first [n] sorted values (nearest rank); null when [n] is 0. */
internal fun percentile(sorted: IntArray, n: Int, p: Int): Int? {
    if (n <= 0) return null
    val rank = (p * n + 99) / 100 // ceil(p/100 * n)
    return sorted[(rank - 1).coerceIn(0, n - 1)]
}

/**
 * `key=rate` for each of [keys] from two counter snapshots [dtMs] apart: per second, one decimal
 * below 100, whole numbers above. A counter that went backwards (reset) reads 0.
 */
internal fun ratesLine(keys: List<String>, prev: LongArray, now: LongArray, dtMs: Long): String {
    val sb = StringBuilder()
    for (i in keys.indices) {
        if (sb.isNotEmpty()) sb.append(' ')
        sb.append(keys[i]).append('=').append(rateText(now[i] - prev[i], dtMs))
    }
    return sb.toString()
}

internal fun rateText(delta: Long, dtMs: Long): String {
    if (dtMs <= 0 || delta <= 0) return "0"
    val perS = delta * 1000.0 / dtMs
    return if (perS >= 100) Math.round(perS).toString() else (Math.round(perS * 10) / 10.0).toString()
}
