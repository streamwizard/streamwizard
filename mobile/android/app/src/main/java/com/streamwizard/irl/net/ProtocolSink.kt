package com.streamwizard.irl.net

import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.CaptureOrderMerger
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * The protocol's [EncodedFrameSink] (SWIRL-18): frames of both encoders → [CaptureOrderMerger]
 * (capture order across video and audio, §4.5; it re-places `AUDIO_CONFIG`) → [uplink] with the
 * wire frame type.
 *
 * Never blocks the encoder threads: [onFrame] takes one short lock (the merger is sans-IO and
 * the uplink's `nativeSendFrame` only copies the bytes into a bounded queue), and the merger
 * holds a frame at most [maxWaitUs] for a stalled lane. A ticker ([startTicker]) polls the
 * merger so held frames go out even when neither encoder delivers; [stop] releases the rest.
 */
class ProtocolSink(
    private val uplink: FrameUplink,
    maxWaitUs: Long = 200_000,
    private val clockUs: () -> Long = CaptureClock::nowUs,
) : EncodedFrameSink {

    /** Frames per wire type handed to the uplink, and how many of those it took. */
    data class TypeCount(val forwarded: Long, val accepted: Long)

    data class Snapshot(
        val perType: Map<FrameType, TypeCount>,
        /** Frames that arrived after the merger had given up waiting for their lane. */
        val lateFrames: Long,
        /** Frames the uplink threw on (counted, never rethrown into the encoder). */
        val errors: Long,
        /** Audio waits for video (false while video is known failed, SWIRL-169). */
        val videoActive: Boolean = true,
    ) {
        val forwarded: Long get() = perType.values.sumOf { it.forwarded }
        val accepted: Long get() = perType.values.sumOf { it.accepted }
    }

    private val lock = Any()

    // Guarded by lock.
    private val merger = CaptureOrderMerger(maxWaitUs)
    private val forwarded = LongArray(FrameType.entries.size)
    private val accepted = LongArray(FrameType.entries.size)
    private var errors = 0L
    private var stopped = false

    private var ticker: ScheduledExecutorService? = null

    override fun onFrame(frame: EncodedFrame) {
        synchronized(lock) {
            if (stopped) return
            forward(merger.push(frame, clockUs()))
        }
    }

    /** Releases frames that became safe or waited too long. */
    fun poll() {
        PipePowerCounters.add(PipeCount.MERGE_TICKS)
        synchronized(lock) {
            if (stopped) return
            forward(merger.poll(clockUs()))
        }
    }

    /** Whether the audio lane delivers; video is never held for an inactive lane. */
    fun setAudioActive(active: Boolean) = setLaneActive(CaptureOrderMerger.Lane.AUDIO, active)

    /**
     * Whether the video lane delivers (SWIRL-169: false while the video half is known failed);
     * audio is never held for an inactive lane. Going inactive releases held audio at once.
     */
    fun setVideoActive(active: Boolean) = setLaneActive(CaptureOrderMerger.Lane.VIDEO, active)

    private fun setLaneActive(lane: CaptureOrderMerger.Lane, active: Boolean) {
        synchronized(lock) {
            merger.setActive(lane, active)
            if (!stopped) forward(merger.poll(clockUs()))
        }
    }

    /** Polls every [periodMs] on a daemon thread until [stop]. */
    fun startTicker(periodMs: Long = 50) {
        synchronized(lock) {
            if (ticker != null || stopped) return
            ticker = Executors.newSingleThreadScheduledExecutor { r ->
                Thread(r, "swirl-merge-tick").apply { isDaemon = true }
            }.also { it.scheduleWithFixedDelay(::poll, periodMs, periodMs, TimeUnit.MILLISECONDS) }
        }
    }

    /** Stops the ticker and sends what the merger still holds, in capture order. Idempotent. */
    fun stop() {
        val t = synchronized(lock) {
            if (!stopped) {
                forward(merger.flush())
                stopped = true
            }
            ticker.also { ticker = null }
        }
        t?.shutdownNow()
    }

    fun snapshot(): Snapshot = synchronized(lock) {
        Snapshot(
            perType = FrameType.entries.associateWith { TypeCount(forwarded[it.ordinal], accepted[it.ordinal]) },
            lateFrames = merger.lateFrames,
            errors = errors,
            videoActive = merger.isActive(CaptureOrderMerger.Lane.VIDEO),
        )
    }

    private fun forward(frames: List<EncodedFrame>) {
        for (f in frames) {
            forwarded[f.type.ordinal]++
            val ok = try {
                uplink.send(f)
            } catch (e: RuntimeException) {
                errors++
                false
            }
            if (ok) accepted[f.type.ordinal]++
        }
    }
}
