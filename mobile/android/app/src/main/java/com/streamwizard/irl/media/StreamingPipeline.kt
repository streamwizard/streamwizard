package com.streamwizard.irl.media

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.media.audio.MicMute
import com.streamwizard.irl.media.audio.MicrophoneAacEncoder
import com.streamwizard.irl.media.camera.Camera2VideoSource
import com.streamwizard.irl.media.camera.CameraDevicePort
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CameraSelection
import com.streamwizard.irl.media.camera.CameraSettingsStore
import com.streamwizard.irl.media.camera.CameraSwitcher
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.SharedPreferencesCameraSettings
import com.streamwizard.irl.media.camera.SwitchAction
import com.streamwizard.irl.media.camera.SwitchKeyframeTrigger
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.camera.VideoTimestampGuard
import com.streamwizard.irl.media.camera.ZoomSupport
import com.streamwizard.irl.media.camera.zoomSupport
import com.streamwizard.irl.media.camera.planCapture
import com.streamwizard.irl.media.camera.planSwitch
import com.streamwizard.irl.media.camera.recreatesEncoder
import com.streamwizard.irl.media.encoder.EncoderCatalog
import com.streamwizard.irl.media.encoder.EncoderChoice
import com.streamwizard.irl.media.encoder.EncoderDescriptor
import com.streamwizard.irl.media.encoder.EncoderRequest
import com.streamwizard.irl.media.encoder.EncoderSettings
import com.streamwizard.irl.media.encoder.MediaCodecCatalog
import com.streamwizard.irl.media.encoder.MediaCodecVideoEncoder
import com.streamwizard.irl.media.encoder.VideoBitrateTarget
import com.streamwizard.irl.media.encoder.selectEncoder
import com.streamwizard.irl.media.recording.LocalRecorder
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * Runtime control of the video encoder for the protocol sender (SWIRL-18): server `FEEDBACK`
 * keyframe requests and bitrate targets. Both are thread-safe and return at once.
 */
interface VideoEncoderControl {
    fun requestKeyframe()

    fun setBitrate(bps: Int)
}

/**
 * The pipeline as the stream controller (`stream.StreamController`, SWIRL-98) uses it, so the
 * controller's state machine runs on the JVM with a fake. [CameraEncodePipeline] is the real one;
 * the threading rules are its.
 */
interface StreamingPipeline : VideoEncoderControl {
    fun prepare(): CameraPlan?

    /** [encodeVideo] false: the run starts with its video encoder idle ([setVideoEncoding], SWIRL-373). */
    fun start(preview: Surface?, bitrateBps: Int, allowSoftware: Boolean, withAudio: Boolean, encodeVideo: Boolean = true)

    fun attachPreview(surface: Surface)

    fun detachPreview()

    fun stop()

    fun addSink(sink: EncodedFrameSink)

    fun removeSink(sink: EncodedFrameSink)

    val isAudioActive: Boolean

    /**
     * The video bitrate last asked of the running encoder (start bitrate or a later [setBitrate]),
     * bps, also between the two encoders of a video restart; null while the pipeline is stopped.
     * A new sender after a session switch starts from it.
     */
    val videoBitrateBps: Int?

    /**
     * Microphone mute (SWIRL-114), thread-safe, kept across runs and audio restarts: muted audio
     * is encoded silence on the normal timeline. Takes effect for the next chunk encoded.
     */
    fun setMicMuted(muted: Boolean)

    /** Microphone input gain (SWIRL-116), dB, clamped; thread-safe, kept across runs, ramps in over one chunk. */
    fun setMicGainDb(db: Float) {}

    /** Noise reduction (SWIRL-301, RNNoise at 48 kHz); thread-safe, live and later runs, delay compensated in the timestamps. */
    fun setNoiseReduction(on: Boolean) {}

    /** SWIRL-65: the stream overlays drawn into the preview (on) or left out while the layout canvas shows them itself; any thread. */
    fun setOverlayInPreview(on: Boolean) {}

    /** The video format (SWIRL-117) for the next [prepare] and [start]; a running stream keeps its own. */
    fun setVideoFormat(format: VideoFormat) {}

    /**
     * SWIRL-373: off, the camera writes only what the screen shows and the video encoder gets no
     * frames (before live: nothing is sent); on (the default) it encodes. The microphone's AAC
     * encoder follows it (SWIRL-383; capture and meter run either way). Kept across runs and
     * video and audio restarts; a new run takes [start]'s `encodeVideo`. Control thread.
     */
    fun setVideoEncoding(on: Boolean) {}

    /** The mic level since the previous call (for a ~15 Hz meter); null without running audio. Any thread. */
    fun micLevel(): AudioLevel? = null

    /** What the media watchdog needs (SWIRL-123); cheap and safe from any thread. */
    fun health(): MediaHealthSample

    /**
     * Restarts camera and video encoder (control thread) at the current bitrate, with [preview]
     * when given; the new encoder starts with CONFIG + keyframe. Audio keeps running. A no-op
     * while the pipeline is stopped.
     */
    fun restartVideo(preview: Surface?)

    /** Restarts the microphone and its encoder (control thread); video keeps running. */
    fun restartAudio()

    /**
     * Whether "camera [cameraId] is available" (`CameraManager.AvailabilityCallback`, SWIRL-168)
     * can mean that the camera video wants is free again: the camera every start and video
     * restart opens now (the streamer's selection, so after a switch the new one), or a logical
     * camera it belongs to. Cheap and safe from any thread.
     */
    fun isVideoCamera(cameraId: String): Boolean

    fun snapshot(): PipelineSnapshot?
}
