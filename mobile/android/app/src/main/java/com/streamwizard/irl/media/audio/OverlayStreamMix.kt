package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.CaptureClock
import kotlin.math.abs
import kotlin.math.floor

/** Jitter buffer for overlay sound (SWIRL-363): a block plays this long after it arrived. Tuned on the S24, see SWIRL-363. */
const val OVERLAY_SYNC_DELAY_MS = 50

/**
 * Overlay sound in the stream audio (SWIRL-363, §8.2). The overlay pages send their Web Audio as
 * PCM blocks ([push], main thread); the encoder thread adds it to each mic chunk after the mic
 * mute ([mixInto]), so a muted mic still carries alerts. One ring per page frame and stream, resampled to
 * the mic format and scaled by the overlay's stream gain on the way in. A frame's blocks play
 * back to back; the first block after a gap (or after falling behind by more than the delay) starts
 * [OVERLAY_SYNC_DELAY_MS] after its arrival, minus its own length. Mic chunks take the overlay
 * samples scheduled for their capture time: late samples are dropped, missing ones are silence.
 * Without a running mic encoder (no permission, no pipeline) blocks are dropped. A block whose end
 * would land more than twice the delay ahead (a page sending faster than real time) is dropped
 * before any work, so a flood keeps the ring bounded and the queued sound. Resampling runs outside
 * the lock the encoder thread takes; nothing allocates per sample.
 */
class OverlayStreamMix(private val clockUs: () -> Long = CaptureClock::nowUs) {
    private val lock = Any()

    // One [push] at a time (pages may push from more than one thread): a ring's resampler is the pusher's alone.
    private val pushLock = Any()
    private val rings = HashMap<RingKey, Ring>()

    // Mic format from the last [mixInto]; 0: no encoder seen yet.
    private var rate = 0
    private var channels = 0
    private var lastMixUs = 0L
    private var acc = IntArray(0)

    /**
     * A PCM message from [frame] (a page frame's identity), its stream gain already on the
     * squared curve. The message is untrusted: anything that is not a valid block is dropped.
     */
    fun push(frame: Any, gain: Float, message: ByteArray) {
        val pcm = OverlayPcm.parse(message) ?: return
        synchronized(pushLock) {
            val now = clockUs()
            val key = RingKey(frame, pcm.streamId)
            val ring = synchronized(lock) {
                if (rate == 0 || now - lastMixUs > IDLE_US) {
                    rings.clear()
                    return
                }
                val r = rings[key] ?: newRing(key)
                r.lastPushUs = now
                if (!r.accept(pcm, now)) return
                r
            }
            val frames = ring.resample(pcm, gain.coerceIn(0f, 1f))
            // Removed or replaced meanwhile (tap off, format change): the block goes.
            synchronized(lock) { if (rings[key] === ring) ring.append(frames) }
        }
    }

    /** [frame] is gone or its tap is off: its queued sound goes too. */
    fun remove(frame: Any) {
        synchronized(lock) { rings.keys.removeAll { it.frame == frame } }
    }

    /** Encoder thread, after the mic mute: adds the overlay sound for [chunk]'s capture time, clipped to 16 bits. */
    fun mixInto(chunk: PcmChunk, sampleRate: Int) {
        val now = clockUs()
        synchronized(lock) {
            if (sampleRate != rate || chunk.channels != channels) {
                rate = sampleRate
                channels = chunk.channels
                rings.clear()
            }
            lastMixUs = now
            if (rings.isEmpty()) return
            val total = chunk.frames * channels
            if (acc.size < total) acc = IntArray(total)
            acc.fill(0, 0, total)
            var any = false
            for (ring in rings.values) if (ring.read(chunk.captureTsUs, chunk.frames, acc)) any = true
            if (!any) return
            val s = chunk.shorts
            for (i in 0 until total) s.put(i, (s.get(i) + acc[i]).coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort())
        }
    }

    private fun newRing(key: RingKey): Ring {
        // A page can open many frames: the one that sent least recently makes room.
        if (rings.size >= MAX_RINGS) rings.entries.minByOrNull { it.value.lastPushUs }?.let { rings.remove(it.key) }
        return Ring(rate, channels).also { rings[key] = it }
    }

    /** One frame can tap several audio contexts ([OverlayPcm.streamId]); each is its own stream. */
    private data class RingKey(val frame: Any, val streamId: Int)

    /** One frame's sound at the mic [rate] and [channels], indexed by sample frame; frame [anchorIdx] plays at [anchorUs]. */
    private class Ring(val rate: Int, val channels: Int) {
        val capFrames = rate * MAX_BUFFER_MS / 1000
        val buf = ShortArray(capFrames * channels)
        var head = 0L
        var tail = 0L
        var anchored = false
        var anchorIdx = 0L
        var anchorUs = 0L

        /** The frame the next mic chunk should start at (snaps away timestamp jitter); [NONE] before the first read. */
        var next = NONE
        var lastPushUs = 0L

        // Pusher side only ([pushLock]): the linear resampler, [phase] is the next output's position in the
        // input block (index -1 is [prev]); [out] holds its output until [append].
        var inRate = 0
        var inChannels = 0
        var phase = 0.0
        val prev = FloatArray(2)
        var out = ShortArray(0)

        fun timeUs(idx: Long) = anchorUs + (idx - anchorIdx) * 1_000_000L / rate

        /** Under [lock]: false drops [pcm]; anchors again after a gap, an underrun, a format change or a late drift. */
        fun accept(pcm: OverlayPcm, nowUs: Long): Boolean {
            val target = nowUs - pcm.durationUs + SYNC_DELAY_US
            // Underrun: the mic already read past the end, a block placed there would be late.
            val underrun = next != NONE && tail < next
            if (anchored && !underrun) {
                val drift = timeUs(tail) - target
                // Faster than real time beyond what the ring holds: the new block goes. A burst after a
                // stalled page or UI thread (a few blocks at once) still fits and plays.
                if (drift > MAX_AHEAD_US) return false
                if (drift >= -SYNC_DELAY_US && pcm.sampleRate == inRate && pcm.channels == inChannels) return true
            }
            anchored = true
            head = tail
            anchorIdx = tail
            anchorUs = target
            next = NONE
            inRate = pcm.sampleRate
            inChannels = pcm.channels
            phase = 0.0
            prev.fill(0f)
            return true
        }

        /** Outside [lock]: [pcm] at the mic rate and channels, scaled by [gain], into [out]; the frame count. */
        fun resample(pcm: OverlayPcm, gain: Float): Int {
            val n = pcm.frames
            val step = inRate.toDouble() / rate
            val max = ((n - phase) / step).toInt() + 2
            if (out.size < max * channels) out = ShortArray(max * channels)
            var m = 0
            while (phase <= n - 1) {
                val i = floor(phase).toInt()
                val frac = (phase - i).toFloat()
                for (c in 0 until channels) {
                    val a = input(pcm, i, c)
                    val v = if (frac == 0f) a else a + (input(pcm, i + 1, c) - a) * frac
                    out[m * channels + c] = (v * gain).coerceIn(-32768f, 32767f).toInt().toShort()
                }
                m++
                phase += step
            }
            phase -= n
            for (c in 0 until channels) prev[c] = input(pcm, n - 1, c)
            return m
        }

        /** Under [lock]: [frames] of [out] onto the tail. Full: the oldest go. */
        fun append(frames: Int) {
            // Only the last ring's worth can stay: skip the rest, then at most two bulk copies (wrap).
            val skip = maxOf(0, frames - capFrames)
            tail += skip
            var j = skip
            while (j < frames) {
                val at = (tail % capFrames).toInt()
                val n = minOf(frames - j, capFrames - at)
                System.arraycopy(out, j * channels, buf, at * channels, n * channels)
                j += n
                tail += n
            }
            if (tail - head > capFrames) head = tail - capFrames
        }

        /** Input frame [i] (-1: the previous block's last) as mic channel [c]: copied, duplicated or averaged. */
        private fun input(pcm: OverlayPcm, i: Int, c: Int): Float = when {
            i < 0 -> prev[c]
            inChannels == channels -> pcm.sample(i * inChannels + c)
            inChannels == 1 -> pcm.sample(i)
            else -> (pcm.sample(2 * i) + pcm.sample(2 * i + 1)) * 0.5f
        }

        /** Adds the samples scheduled for mic frames captured from [tsUs] on ([n] frames) to [acc]; true when any. */
        fun read(tsUs: Long, n: Int, acc: IntArray): Boolean {
            if (!anchored) return false
            var k0 = anchorIdx + Math.floorDiv((tsUs - anchorUs) * rate + 500_000L, 1_000_000L)
            if (next != NONE && abs(k0 - next) <= rate / SNAP_DIVISOR) k0 = next
            next = k0 + n
            val from = maxOf(k0, head)
            val to = minOf(k0 + n, tail)
            var k = from
            while (k < to) {
                val src = (k % capFrames).toInt() * channels
                val dst = (k - k0).toInt() * channels
                for (c in 0 until channels) acc[dst + c] += buf[src + c]
                k++
            }
            // Played, or too late to play: dropped.
            if (to > head) head = to
            return to > from
        }
    }

    private companion object {
        const val SYNC_DELAY_US = OVERLAY_SYNC_DELAY_MS * 1_000L

        /** Each frame's ring holds this much; more is dropped, oldest first. */
        const val MAX_BUFFER_MS = 500

        /** A new block may start at most this far past its real-time place (300 ms): room for a burst, the ring still holds it. */
        const val MAX_AHEAD_US = MAX_BUFFER_MS * 1_000L - 2 * SYNC_DELAY_US

        /** Rings at most (all overlays' frames together). */
        const val MAX_RINGS = 16

        /** No mic chunk this long: the encoder is gone, blocks are dropped. */
        const val IDLE_US = 1_000_000L

        /** A mic chunk within rate / this (2 ms) of where the last one ended continues it. */
        const val SNAP_DIVISOR = 500

        const val NONE = Long.MIN_VALUE
    }
}

/**
 * One PCM block from an overlay page (SWIRL-363), little-endian: version 1, channels (1 or 2),
 * stream id (0..3: one per tapped audio context in the frame), a zero byte, sample rate (uint32),
 * then 16-bit interleaved samples. [data] is the whole message.
 */
internal class OverlayPcm private constructor(val channels: Int, val streamId: Int, val sampleRate: Int, val frames: Int, private val data: ByteArray) {
    val durationUs: Long get() = frames * 1_000_000L / sampleRate

    /** Sample [k] (interleaved) as a float in 16-bit units. */
    fun sample(k: Int): Float {
        val o = HEADER + 2 * k
        return ((data[o].toInt() and 0xFF) or (data[o + 1].toInt() shl 8)).toShort().toFloat()
    }

    companion object {
        const val HEADER = 8
        const val VERSION = 1
        const val MAX_FRAMES = 4096
        const val MAX_STREAM_ID = 3
        const val MIN_RATE = 8_000L
        const val MAX_RATE = 96_000L

        /** The block in [m], or null when anything about it is off. */
        fun parse(m: ByteArray): OverlayPcm? {
            if (m.size < HEADER || m[0].toInt() != VERSION || m[3].toInt() != 0) return null
            val stream = m[2].toInt()
            if (stream !in 0..MAX_STREAM_ID) return null
            val ch = m[1].toInt()
            if (ch != 1 && ch != 2) return null
            var rate = 0L
            for (b in 3 downTo 0) rate = (rate shl 8) or (m[4 + b].toLong() and 0xFF)
            if (rate !in MIN_RATE..MAX_RATE) return null
            val body = m.size - HEADER
            if (body % (2 * ch) != 0) return null
            val frames = body / (2 * ch)
            if (frames == 0 || frames > MAX_FRAMES) return null
            return OverlayPcm(ch, stream, rate.toInt(), frames, m)
        }
    }
}
