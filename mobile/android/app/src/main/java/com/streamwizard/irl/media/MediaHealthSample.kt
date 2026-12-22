package com.streamwizard.irl.media

/**
 * A camera or video encoder failure the pipeline was told about (SWIRL-123), at [atUs] on the
 * capture clock. The message is the platform's, never a key or secret.
 */
data class VideoFault(val kind: Kind, val message: String, val atUs: Long) {
    enum class Kind {
        /** Camera disconnected (another app took it), camera device or session error. */
        CAMERA,

        /** The video encoder reported an error or did not start. */
        ENCODER,

        /** No usable encoder at all: a restart cannot help. */
        NO_ENCODER,
    }
}

/**
 * What the stream's media watchdog (`stream.MediaWatchdog`, SWIRL-123) reads from the pipeline on
 * every tick. Times are the capture clock (BOOTTIME µs); "frame" times are when an encoded frame
 * came out of its encoder (arrival at the pipeline's fan-out), so they say that fresh media is
 * going out, whatever its capture timestamp.
 */
data class MediaHealthSample(
    /** When the current video run (start or restart) began; null while the pipeline is stopped. */
    val videoRunStartedUs: Long? = null,
    /** Newest encoded video frame (any run). */
    val lastVideoFrameUs: Long? = null,
    /** A failure reported during the current video run. */
    val videoFault: VideoFault? = null,
    /**
     * When the latest deliberate camera change of the current video run was asked for: a switch
     * to another camera on the running encoder (SWIRL-107) or a front-camera mirror change, each
     * a short pause in the frames. Null when there was none.
     */
    val videoSwitchStartedUs: Long? = null,
    /** The stream asked for audio (microphone permission granted). */
    val audioWanted: Boolean = false,
    /** When the current microphone run began. */
    val audioRunStartedUs: Long? = null,
    /** Newest encoded audio frame (any run). */
    val lastAudioFrameUs: Long? = null,
    /** The microphone encoder of the current run ended with this error. */
    val audioError: String? = null,
    /** Android 10+: the system silences the microphone for another app or a call. */
    val micSilenced: Boolean = false,
    /** A phone or VoIP call is in progress (`AudioManager` mode); it holds the microphone. */
    val inCall: Boolean = false,
)

/** Arrival times of the newest encoded video and audio frames (any thread; a fan-out sink). */
class MediaActivity(private val clockUs: () -> Long = CaptureClock::nowUs) : EncodedFrameSink {
    @Volatile var lastVideoUs: Long? = null
        private set

    @Volatile var lastAudioUs: Long? = null
        private set

    override fun onFrame(frame: EncodedFrame) {
        when (frame.type) {
            FrameType.KEY, FrameType.DELTA -> lastVideoUs = clockUs()
            FrameType.AUDIO -> lastAudioUs = clockUs()
            FrameType.CONFIG, FrameType.AUDIO_CONFIG -> Unit
        }
    }
}
