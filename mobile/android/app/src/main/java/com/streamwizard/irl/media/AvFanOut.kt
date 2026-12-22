package com.streamwizard.irl.media

import android.util.Log
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Repeats the AudioSpecificConfig with every video keyframe (§4.4: `AUDIO_CONFIG` before the
 * first audio frame and again with every `VIDEO_CONFIG`), so a receiver that starts at any
 * keyframe can decode audio too.
 *
 * It remembers the newest [FrameType.AUDIO_CONFIG] that passes and puts a copy, stamped with the
 * video config's capture timestamp, right before each video [FrameType.CONFIG] (the order the
 * ingest's fake phone uses). Not thread-safe; [AvFanOut] serializes it.
 */
class AudioConfigRepeater {
    private var audioConfig: EncodedFrame? = null

    var repeated = 0L
        private set

    fun expand(frame: EncodedFrame): List<EncodedFrame> = when (frame.type) {
        FrameType.AUDIO_CONFIG -> {
            audioConfig = frame
            listOf(frame)
        }
        FrameType.CONFIG -> {
            val asc = audioConfig
            if (asc == null) {
                listOf(frame)
            } else {
                repeated++
                listOf(asc.restamped(frame.captureTsUs), frame)
            }
        }
        else -> listOf(frame)
    }

    /** Forgets the audio config (audio stopped). */
    fun reset() {
        audioConfig = null
    }
}

/**
 * The one sink both encoders deliver to. It serializes the video and audio threads (one lock),
 * runs the [AudioConfigRepeater] and hands every frame to the attached sinks in that order. Sinks
 * therefore never see two frames at once, but the order is arrival order: the video and audio
 * encoders have different latencies, so the frames are not in capture order across the two
 * streams. A sender that needs capture order (the protocol, §4.5) runs them through a
 * [CaptureOrderMerger] first.
 */
class AvFanOut : EncodedFrameSink {
    private val sinks = CopyOnWriteArrayList<EncodedFrameSink>()
    private val repeater = AudioConfigRepeater()
    private val lock = Any()

    private var newestVideoTsUs: Long? = null
    private var newestAudioTsUs: Long? = null

    val audioConfigsRepeated: Long get() = synchronized(lock) { repeater.repeated }

    /**
     * Newest audio minus newest video capture timestamp that arrived, read atomically: a sanity
     * check that both streams are on one clock (it moves by the encoders' latency difference and
     * one frame, not by seconds). Null until both arrived.
     */
    val headOffsetUs: Long?
        get() = synchronized(lock) {
            val a = newestAudioTsUs
            val v = newestVideoTsUs
            if (a != null && v != null) a - v else null
        }

    fun add(sink: EncodedFrameSink) {
        sinks += sink
    }

    fun remove(sink: EncodedFrameSink) {
        sinks -= sink
    }

    fun clear() {
        sinks.clear()
        synchronized(lock) {
            repeater.reset()
            newestAudioTsUs = null
            newestVideoTsUs = null
        }
    }

    override fun onFrame(frame: EncodedFrame) {
        synchronized(lock) {
            when (frame.type) {
                FrameType.AUDIO -> newestAudioTsUs = frame.captureTsUs
                FrameType.KEY, FrameType.DELTA -> newestVideoTsUs = frame.captureTsUs
                else -> Unit
            }
            for (f in repeater.expand(frame)) {
                for (sink in sinks) {
                    try {
                        sink.onFrame(f)
                    } catch (e: RuntimeException) {
                        Log.e(TAG, "sink $sink failed on $f", e)
                    }
                }
            }
        }
    }

    private companion object {
        const val TAG = "SwirlFanOut"
    }
}
