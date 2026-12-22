package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType

/**
 * When the streamer's recording (SWIRL-122) starts its next MP4 part, and what the new part gets
 * before its video config. [LocalRecorder] asks [cut] for every frame it writes, in order.
 *
 * A part ends at the first video `CONFIG` (the encoder sends one before every keyframe, about
 * every 2 s) once it has run [partUs], so every part starts decodable. Audio arrives before the
 * video it goes with, so audio captured after the cut is already in the old part: the new part
 * gets the newest audio config and that audio again (kept for [keepAudioUs]), so it starts with
 * sound. Only that audio (tens of ms) is in both parts.
 *
 * Not thread-safe: the recorder thread only.
 */
class Mp4Parts(private val partUs: Long, private val keepAudioUs: Long = 1_000_000) {
    private var partStartUs: Long? = null
    private var audioConfig: EncodedFrame? = null
    private val recentAudio = ArrayDeque<EncodedFrame>()

    /**
     * Null: [frame] goes into the current part. Else close the current part, open the next one
     * with the returned frames, then write [frame] (its video config) there.
     */
    fun cut(frame: EncodedFrame): List<EncodedFrame>? {
        when (frame.type) {
            FrameType.AUDIO_CONFIG -> audioConfig = frame
            FrameType.AUDIO -> {
                recentAudio.addLast(frame)
                while (frame.captureTsUs - recentAudio.first().captureTsUs > keepAudioUs) recentAudio.removeFirst()
            }
            FrameType.CONFIG -> {
                val start = partStartUs
                if (start != null && frame.captureTsUs - start < partUs) return null
                partStartUs = frame.captureTsUs
                if (start == null) return null
                return listOfNotNull(audioConfig) + recentAudio.filter { it.captureTsUs >= frame.captureTsUs }
            }
            FrameType.KEY, FrameType.DELTA -> Unit
        }
        return null
    }
}
