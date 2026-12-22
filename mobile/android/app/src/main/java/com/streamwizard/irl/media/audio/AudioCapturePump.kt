package com.streamwizard.irl.media.audio

import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/** Where the pump reads PCM from (an `AudioRecord` on the phone, a fake in tests). */
interface PcmSource {
    /**
     * Blocking read of up to [bytes] bytes into [dst] at position 0 (the position is left as is);
     * returns the bytes read or a negative error.
     */
    fun read(dst: ByteBuffer, bytes: Int): Int

    /** Writes the latest BOOTTIME timestamp into [out]; false if none is available. */
    fun timestamp(out: MutableAnchor): Boolean
}

/** An allocation-free [AudioTimestamper.Anchor]. */
class MutableAnchor {
    var framePosition = 0L
    var timeUs = 0L
}

/** The capture thread's clock (BOOTTIME µs); an interface so reading it does not box. */
fun interface MicrosClock {
    fun nowUs(): Long
}

/**
 * The capture side of the microphone pipeline (architecture §3.4, audio): one [step] is one
 * blocking read into a pooled [PcmChunk], its timestamp, and the hand-off to the encoder thread.
 * Nothing else runs on the capture thread, so encoder stalls, GC of other threads and file I/O
 * cannot delay the next read and overrun `AudioRecord`.
 *
 * - Chunks are stamped in read order by [AudioTimestamper]. Before it has a model (waiting for the
 *   first anchor) chunks are held here and stamped once it has one.
 * - The [PcmHandoff] drops its oldest queued chunk when the encoder is a whole pool behind. If
 *   every chunk is held here instead (no model for longer than the pool lasts), the oldest held
 *   chunk is dropped and passed to [AudioTimestamper.skip]. Both count in [droppedChunks].
 * - A mic delay ([setMicDelayUs], SWIRL-197) goes to [AudioTimestamper.setMicDelay] before the
 *   next read, after a route change reported with it. Buffers the timestamper drops at a delay
 *   increase ([AudioTimestamper.DROPPED]) are recycled and counted in [micDelayDroppedChunks].
 * - The input gain ([MicGain], SWIRL-116) changes the samples after stamping, before the meters
 *   and the hand-off; timestamps do not depend on it.
 * - Noise reduction ([MicDenoise], SWIRL-301) runs right after the gain. Its fixed delay is added
 *   to the mic delay while it runs, so a switch changes the stamps exactly like a mic delay change.
 * - [handOff] off (SWIRL-383, no AAC encoder before Go Live): chunks are still read, stamped,
 *   gained, denoised and metered, then recycled instead of published. The stamps stay continuous.
 * - Steady state allocates nothing: chunks, the anchor holder and the timestamper's state are
 *   preallocated (see `AudioCapturePumpTest`).
 *
 * The counters are written by the capture thread and readable from any thread.
 */
class AudioCapturePump(
    private val source: PcmSource,
    private val handoff: PcmHandoff,
    val timestamper: AudioTimestamper,
    private val format: PcmFormat,
    private val clock: MicrosClock,
    private val level: LevelMeter? = null,
    /** Input gain (SWIRL-116), applied before both meters and the encoder. */
    private val gain: MicGain? = null,
    /** A second meter (the screen's fast level poll, SWIRL-116); fed like [level]. */
    private val fastLevel: LevelMeter? = null,
    /** Noise reduction (SWIRL-301), after the gain; its delay is added to the mic delay. */
    private val denoise: MicDenoise? = null,
) {
    private val anchor = MutableAnchor()

    // Route changes reported from any thread ([onRouteChanged]); the capture thread passes them on.
    private val routeChangesReported = AtomicInteger()
    private var routeChangesPassed = 0

    // The mic delay requested from any thread ([setMicDelayUs]) and the one passed on.
    private val micDelayRequestedUs = AtomicLong()
    private var micDelayPassedUs = 0L

    // Chunks read but not stamped yet (only while the timestamper has no model).
    private val held = arrayOfNulls<PcmChunk>(handoff.chunks)
    private var heldHead = 0
    private var heldSize = 0

    // Bulk copy of a chunk for the meters (capture thread only; sized on first use).
    private var meterScratch = ShortArray(0)

    @Volatile var reads = 0L
        private set

    /** Stamped chunks go to the encoder thread (true) or straight back to the pool (meter only). Any thread. */
    @Volatile var handOff = true

    /** Clock time of the newest successful read, 0 before the first (not nullable: no boxing per read). */
    @Volatile var lastReadUs = 0L
        private set

    /** Chunks dropped here before stamping (see the class comment). */
    @Volatile var droppedUnstamped = 0L
        private set

    /** The negative `read` result that ended capture, or 0. */
    @Volatile var readError = 0
        private set

    // Timestamper state, copied for other threads (the timestamper itself is not thread-safe).
    @Volatile var path = AudioTimestamper.Path.WAITING
        private set
    @Volatile var anchorsAccepted = 0L
        private set
    @Volatile var anchorsRejected = 0L
        private set
    @Volatile var steps = 0L
        private set
    @Volatile var clamped = 0L
        private set
    @Volatile var driftPpm = Double.NaN
        private set
    @Volatile var lastErrorUs = 0.0
        private set
    @Volatile var inputLatencyUs = Long.MIN_VALUE
        private set
    @Volatile var overruns = 0L
        private set
    @Volatile var overrunLostUs = 0L
        private set
    @Volatile var routeChanges = 0L
        private set

    /** The mic delay the timestamper applies now, µs. */
    @Volatile var micDelayUs = 0L
        private set

    /** Chunks dropped at mic delay increases (their time was already covered). */
    @Volatile var micDelayDroppedChunks = 0L
        private set

    /** All chunks dropped so far: by the hand-off (encoder behind) and here (no model yet). */
    val droppedChunks: Long get() = handoff.droppedChunks + droppedUnstamped

    /**
     * The microphone route changed (any thread, e.g. the `AudioRouting` callback): the next [step]
     * tells the timestamper ([AudioTimestamper.onRouteChanged]) before its read is stamped.
     */
    fun onRouteChanged() {
        routeChangesReported.incrementAndGet()
    }

    /**
     * The mic delay of the current route (any thread; SWIRL-197): the next [step] passes it to
     * [AudioTimestamper.setMicDelay], after a route change reported before it.
     */
    fun setMicDelayUs(delayUs: Long) {
        require(delayUs >= 0)
        micDelayRequestedUs.set(delayUs)
    }

    /** One read and hand-off; false when the read failed ([readError]) and capture should end. */
    fun step(): Boolean {
        val chunk = handoff.acquire() ?: dropOldestHeld()
        chunk.data.clear()
        val n = source.read(chunk.data, chunk.capacityBytes)
        val nowUs = clock.nowUs()
        if (n < 0) {
            handoff.recycle(chunk)
            readError = n
            return false
        }
        val count = n / format.bytesPerFrame
        if (count == 0) {
            handoff.recycle(chunk)
            return true
        }
        lastReadUs = nowUs // not on empty reads: a mic that returns nothing is not alive
        chunk.frames = count
        chunk.captureTsUs = 0
        val routes = routeChangesReported.get()
        if (routes != routeChangesPassed) {
            routeChangesPassed = routes
            timestamper.onRouteChanged(nowUs)
        }
        val delayUs = micDelayRequestedUs.get() + (denoise?.prepare(format) ?: 0L)
        if (delayUs != micDelayPassedUs) {
            micDelayPassedUs = delayUs
            timestamper.setMicDelay(delayUs)
        }
        val hasAnchor = source.timestamp(anchor)
        timestamper.onRead(count, nowUs, hasAnchor, anchor.framePosition, anchor.timeUs)
        if (gain != null || denoise != null || level != null || fastLevel != null) {
            val s = chunk.shorts
            s.clear()
            s.limit(count * format.channels)
            gain?.apply(s, format.channels)
            denoise?.apply(s, format.channels)
            if (level != null || fastLevel != null) {
                if (meterScratch.size < s.remaining()) meterScratch = ShortArray(chunk.capacityFrames * format.channels)
                LevelMeter.addAll(s, meterScratch, level, fastLevel)
            }
        }

        held[(heldHead + heldSize) % held.size] = chunk
        heldSize++
        while (timestamper.ready && heldSize > 0) {
            val c = held[heldHead]!!
            held[heldHead] = null
            heldHead = (heldHead + 1) % held.size
            heldSize--
            val ts = timestamper.next(c.frames)
            if (ts == AudioTimestamper.DROPPED) {
                handoff.recycle(c)
                micDelayDroppedChunks++
                continue
            }
            c.captureTsUs = ts
            if (handOff) handoff.publish(c) else handoff.recycle(c)
        }
        reads++
        if (reads % STATS_EVERY_READS == 0L) copyStats()
        return true
    }

    /** Copies the timestamper's counters for other threads (also done every few reads). */
    fun copyStats() {
        val t = timestamper
        path = t.path
        anchorsAccepted = t.anchorsAccepted
        anchorsRejected = t.anchorsRejected
        steps = t.steps
        clamped = t.clamped
        driftPpm = if (t.driftMeasured) t.driftPpm else Double.NaN
        lastErrorUs = t.lastErrorUs
        inputLatencyUs = t.latestLatencyUs
        overruns = t.overruns
        overrunLostUs = t.overrunLostUs
        routeChanges = t.routeChanges
        micDelayUs = t.micDelayUs
    }

    private fun dropOldestHeld(): PcmChunk {
        check(heldSize > 0) { "no PCM chunk available" }
        val c = held[heldHead]!!
        held[heldHead] = null
        heldHead = (heldHead + 1) % held.size
        heldSize--
        timestamper.skip(c.frames)
        droppedUnstamped++
        return c
    }

    companion object {
        /** About 4 times a second at 1024-frame reads. */
        const val STATS_EVERY_READS = 12L
    }
}
