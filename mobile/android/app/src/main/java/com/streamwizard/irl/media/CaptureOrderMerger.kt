package com.streamwizard.irl.media

/**
 * Puts the frames of the video and the audio encoder into capture order for one feed that carries
 * both (§4.4, §4.5: the sender hands frames to the protocol in capture order, so `frame_seq` order
 * is capture order). For SWIRL-18's sender; not wired to anything yet.
 *
 * Each encoder delivers its own frames in capture order, but the two have different latencies.
 * The merger queues frames per lane (video: KEY/DELTA/CONFIG, audio: AUDIO) and releases the
 * oldest head when it is safe:
 *
 * - the other lane has a queued frame (compare heads, video first on equal timestamps), or
 * - the other lane already delivered a frame at or after the head's timestamp (it is in capture
 *   order, so nothing earlier can come), or
 * - the other lane is inactive (e.g. no microphone, or a video half known to be failed:
 *   SWIRL-169), or
 * - the head has waited [maxWaitUs] (arrival time, the caller's clock): a stalled encoder must not
 *   hold up the other stream. A frame that arrives later than frames already released goes out at
 *   once and is counted in [lateFrames].
 *
 * `AUDIO_CONFIG` frames are not queued: the merger keeps the newest one and emits it in capture
 * order itself, stamped with the timestamp of the frame it precedes, before the first audio frame
 * (and after a config change) and before every video `CONFIG` (the order of the ingest's fake
 * phone). The copies [AudioConfigRepeater] adds in arrival order only refresh that config.
 *
 * Sans-IO and not thread-safe: the caller serializes [push], [poll] and [flush] and passes the
 * current time. Output timestamps are non-decreasing except for [lateFrames].
 */
class CaptureOrderMerger(private val maxWaitUs: Long = 200_000) {

    enum class Lane { VIDEO, AUDIO }

    private class Queued(val frame: EncodedFrame, val arrivalUs: Long)

    private val queues = mapOf(Lane.VIDEO to ArrayDeque<Queued>(), Lane.AUDIO to ArrayDeque<Queued>())
    private val active = mutableMapOf(Lane.VIDEO to true, Lane.AUDIO to true)
    private val lastPushedTs = mutableMapOf(Lane.VIDEO to Long.MIN_VALUE, Lane.AUDIO to Long.MIN_VALUE)

    // A video CONFIG is followed by its keyframe at the same timestamp.
    private var videoAwaitsKeyframe = false
    private var lastReleasedTs = Long.MIN_VALUE

    private var audioConfig: EncodedFrame? = null
    private var audioConfigSent: EncodedFrame? = null

    var lateFrames = 0L
        private set

    /** Marks a lane as delivering or not; frames are never held for an inactive lane. */
    fun setActive(lane: Lane, isActive: Boolean) {
        active[lane] = isActive
    }

    fun isActive(lane: Lane): Boolean = active.getValue(lane)

    fun push(frame: EncodedFrame, nowUs: Long): List<EncodedFrame> {
        val out = ArrayList<EncodedFrame>()
        if (frame.type == FrameType.AUDIO_CONFIG) {
            audioConfig = frame
            return poll(nowUs)
        }
        val lane = if (frame.type.isAudio) Lane.AUDIO else Lane.VIDEO
        if (frame.captureTsUs < lastReleasedTs) {
            // Its lane was given up on (timeout): too late for capture order, send it now.
            lateFrames++
            emit(frame, out)
            lastPushedTs[lane] = maxOf(lastPushedTs.getValue(lane), frame.captureTsUs)
            return out + poll(nowUs)
        }
        queues.getValue(lane).addLast(Queued(frame, nowUs))
        lastPushedTs[lane] = maxOf(lastPushedTs.getValue(lane), frame.captureTsUs)
        if (lane == Lane.VIDEO) videoAwaitsKeyframe = frame.type == FrameType.CONFIG
        out += poll(nowUs)
        return out
    }

    /** Releases what has become safe or has waited too long (call on a timer as well). */
    fun poll(nowUs: Long): List<EncodedFrame> {
        val out = ArrayList<EncodedFrame>()
        while (true) {
            val v = queues.getValue(Lane.VIDEO).firstOrNull()
            val a = queues.getValue(Lane.AUDIO).firstOrNull()
            val lane = when {
                v != null && a != null -> if (v.frame.captureTsUs <= a.frame.captureTsUs) Lane.VIDEO else Lane.AUDIO
                v != null -> if (safe(v, Lane.AUDIO, nowUs)) Lane.VIDEO else null
                a != null -> if (safe(a, Lane.VIDEO, nowUs)) Lane.AUDIO else null
                else -> null
            } ?: break
            emit(queues.getValue(lane).removeFirst().frame, out)
        }
        return out
    }

    /** Releases everything queued, in capture order (end of stream). */
    fun flush(): List<EncodedFrame> {
        val out = ArrayList<EncodedFrame>()
        while (true) {
            val v = queues.getValue(Lane.VIDEO).firstOrNull()
            val a = queues.getValue(Lane.AUDIO).firstOrNull()
            val lane = when {
                v != null && a != null -> if (v.frame.captureTsUs <= a.frame.captureTsUs) Lane.VIDEO else Lane.AUDIO
                v != null -> Lane.VIDEO
                a != null -> Lane.AUDIO
                else -> break
            }
            emit(queues.getValue(lane).removeFirst().frame, out)
        }
        return out
    }

    /**
     * Whether [head] can go although [other] has nothing queued: [other] is inactive, or has
     * passed [head]'s timestamp (each lane is in capture order; video wins ties, so after a video
     * CONFIG audio at its timestamp waits for the keyframe), or [head] waited [maxWaitUs].
     */
    private fun safe(head: Queued, other: Lane, nowUs: Long): Boolean {
        if (!active.getValue(other) || nowUs - head.arrivalUs >= maxWaitUs) return true
        val ts = head.frame.captureTsUs
        val watermark = lastPushedTs.getValue(other)
        return watermark > ts || (watermark == ts && !(other == Lane.VIDEO && videoAwaitsKeyframe))
    }

    private fun emit(frame: EncodedFrame, out: MutableList<EncodedFrame>) {
        val asc = audioConfig
        if (asc != null) {
            val sendConfig = when (frame.type) {
                FrameType.CONFIG -> true
                FrameType.AUDIO -> audioConfigSent?.data() != asc.data()
                else -> false
            }
            if (sendConfig) {
                out += asc.restamped(frame.captureTsUs)
                audioConfigSent = asc
            }
        }
        out += frame
        if (frame.captureTsUs > lastReleasedTs) lastReleasedTs = frame.captureTsUs
    }
}
