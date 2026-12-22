package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType

/**
 * A recording starts at a video `CONFIG` frame (which the encoder sends right before every
 * keyframe), so the file is decodable from its first byte. Its timestamp is the recording's
 * start: audio before it is dropped.
 *
 * Audio arrives with less latency than video, so access units captured after the start may pass
 * before the video config does. The gate keeps the last [prerollUs] of audio (and the newest
 * `AUDIO_CONFIG`) while closed and releases what belongs to the recording when it opens: the
 * video config, the audio config, then the audio from the start on. After that it passes
 * everything except audio from before the start.
 *
 * Not thread-safe; [LocalRecorder] calls it from the fan-out (serialized).
 */
class RecordingGate(private val prerollUs: Long = 1_000_000) {
    var open = false
        private set

    /** Capture timestamp of the opening video config; null until open. */
    var startTsUs: Long? = null
        private set

    private var audioConfig: EncodedFrame? = null
    private val preroll = ArrayDeque<EncodedFrame>()

    /** The frames to record for [frame] (possibly none, possibly several when opening). */
    fun accept(frame: EncodedFrame): List<EncodedFrame> {
        val start = startTsUs
        if (start != null) {
            return if (frame.type == FrameType.AUDIO && frame.captureTsUs < start) emptyList() else listOf(frame)
        }
        when (frame.type) {
            FrameType.AUDIO_CONFIG -> audioConfig = frame
            FrameType.AUDIO -> {
                preroll.addLast(frame)
                while (frame.captureTsUs - preroll.first().captureTsUs > prerollUs) preroll.removeFirst()
            }
            FrameType.CONFIG -> {
                open = true
                startTsUs = frame.captureTsUs
                val out = ArrayList<EncodedFrame>(preroll.size + 2)
                out += frame
                audioConfig?.let { out += it }
                preroll.filterTo(out) { it.captureTsUs >= frame.captureTsUs }
                preroll.clear()
                audioConfig = null
                return out
            }
            FrameType.KEY, FrameType.DELTA -> Unit
        }
        return emptyList()
    }
}
