package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.CaptureClock

/**
 * The microphone mute switch (SWIRL-114). Muting does not stop anything: `AudioRecord` keeps
 * capturing and every chunk keeps its own capture timestamp, but the PCM handed to the AAC
 * encoder is zeros. So the encoder sends encoded digital silence on the same timeline, and OBS
 * and the A/V timing see one continuous audio stream with no gap and no shift.
 *
 * Applied on the encoder thread just before a chunk goes into the encoder ([apply]):
 * - **Mute** takes effect for every chunk not yet encoded, also chunks captured just before the
 *   press that still wait in the hand-off (a little more silence, never less).
 * - **Unmute** only lets through chunks captured at or after the unmute: a chunk captured while
 *   muted that is encoded later (encoder behind) stays silent, so nothing said while muted is
 *   ever sent.
 *
 * The state lives in the pipeline, so it survives encoder restarts and session switches; set it
 * from any thread. [apply] allocates nothing.
 */
class MicMute(private val clockUs: () -> Long = CaptureClock::nowUs) {
    @Volatile private var muted = false

    /** Capture clock at the last unmute; chunks captured before it stay silent. */
    @Volatile private var unmutedAtUs = Long.MIN_VALUE

    val isMuted: Boolean get() = muted

    @Synchronized
    fun set(value: Boolean) {
        if (value == muted) return
        // Written before the flag, so a reader that sees "unmuted" also sees this time.
        if (!value) unmutedAtUs = clockUs()
        muted = value
    }

    /** Whether a chunk whose first sample was captured at [captureTsUs] must be sent as silence. */
    fun silences(captureTsUs: Long): Boolean = muted || captureTsUs < unmutedAtUs

    /** Zero-fills [chunk]'s PCM when [silences] says so; true when it did. Encoder thread. */
    fun apply(chunk: PcmChunk): Boolean {
        if (!silences(chunk.captureTsUs)) return false
        zero(chunk)
        return true
    }

    private fun zero(chunk: PcmChunk) {
        val data = chunk.data
        val bytes = chunk.frames * chunk.bytesPerFrame
        var i = 0
        while (i + 8 <= bytes) {
            data.putLong(i, 0L)
            i += 8
        }
        while (i < bytes) {
            data.put(i, 0)
            i++
        }
    }
}
