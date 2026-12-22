package com.streamwizard.irl.media.audio

import java.nio.ShortBuffer
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * The microphone input gain (SWIRL-116), [MIN_DB]..[MAX_DB]. Set from any thread ([set]); applied
 * on the capture thread ([apply]) before the level meters and the encoder.
 *
 * A change ramps linearly, frame by frame, from the gain the previous chunk ended on to the new
 * target across one chunk (about 21 ms at 1024 frames), so a slider drag makes no clicks.
 * Samples saturate at the 16-bit range. At 0 dB with no ramp pending [apply] leaves the PCM
 * untouched (bit-exact). The pipeline keeps one, so it survives encoder restarts.
 */
class MicGain {
    @Volatile private var targetDb = 0f

    // Capture thread only: the linear gain the last chunk ended on.
    private var current = 1f

    // Capture thread only: bulk copy of the chunk being scaled (sized on first use).
    private var scratch = ShortArray(0)

    /** The target gain, dB. */
    val gainDb: Float get() = targetDb

    /** Clamped to [MIN_DB]..[MAX_DB]; NaN means 0 dB. Any thread. */
    fun set(db: Float) {
        targetDb = clampDb(db)
    }

    /** Applies the gain to [pcm] from its position to its limit, [channels] interleaved. No allocation after the first call. */
    fun apply(pcm: ShortBuffer, channels: Int) {
        val db = targetDb
        val target = if (db == 0f) 1f else 10f.pow(db / 20f)
        val start = current
        if (start == 1f && target == 1f) return
        val from = pcm.position()
        val frames = (pcm.limit() - from) / channels
        if (frames == 0) return
        val step = (target - start) / frames
        val n = frames * channels
        if (scratch.size < n) scratch = ShortArray(n)
        val buf = scratch
        // One bulk read and write instead of a get/put per sample on the direct buffer.
        pcm.get(buf, 0, n)
        var i = 0
        for (f in 1..frames) {
            // The last frame lands exactly on the target.
            val g = if (f == frames) target else start + step * f
            for (c in 0 until channels) {
                val v = (buf[i] * g).roundToInt()
                buf[i] = v.coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                i++
            }
        }
        pcm.position(from)
        pcm.put(buf, 0, n)
        pcm.position(from)
        current = target
    }

    companion object {
        const val MIN_DB = -20f
        const val MAX_DB = 20f

        fun clampDb(db: Float): Float = if (db.isNaN()) 0f else db.coerceIn(MIN_DB, MAX_DB)
    }
}
