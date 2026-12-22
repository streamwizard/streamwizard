package com.streamwizard.irl.media

import com.streamwizard.irl.media.audio.MicrophoneAacEncoder
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.CameraProcessing
import java.io.File

// Move-only split of [CameraEncodePipeline] (file size limit, SWIRL-112): its snapshot for the screens.

/** What [CameraEncodePipeline.snapshot] reports to the screens. */
data class PipelineSnapshot(
    val running: Boolean,
    val error: String?,
    val camera: CameraPlan?,
    val encoder: CameraEncodePipeline.EncoderInfo?,
    val targetBitrateBps: Int?,
    val stats: FrameStats.Snapshot?,
    val captureToOutputUs: Long?,
    /** Sensor timestamp minus capture clock at exposure start (0 when the clocks agree). */
    val sensorLeadUs: Long?,
    /** Encoded frames whose timestamp is exactly a camera sensor timestamp, of [timestampsChecked]. */
    val timestampsMatched: Long,
    val timestampsChecked: Long,
    /** Detected encoder pts clock and the offset added to it, in ms; null until decided. */
    val ptsClock: String?,
    val malformedBuffers: Long,
    val nonIncreasingTimestamps: Long,
    val keyframesWithoutConfig: Long,
    val recordingDir: File?,
    val recordingFrames: Long,
    val recordingAudioFrames: Long,
    val recordingAvStartOffsetUs: Long?,
    val recordingError: String?,
    val encoders: List<String>,
    /** Null when audio is off ([audioOffReason] says why). */
    val audio: MicrophoneAacEncoder.Snapshot?,
    val audioOffReason: String?,
    /** Newest audio frame minus newest video frame capture timestamp (both encoders running). */
    val avHeadOffsetUs: Long?,
    val audioConfigsRepeated: Long,
    /** Who draws the preview of the running camera ("stage" / "camera" / "none", SWIRL-403); null when stopped. */
    val previewMode: String? = null,
    /** Camera sessions rebuilt for a preview change (each a short gap in the video). */
    val previewReconfigurations: Int = 0,
    /** Switches to another camera id that reached the new camera's first frame (SWIRL-107). */
    val cameraSwitches: Int = 0,
    /**
     * Switch request to the new camera's first encoded picture (its new encoder), or to its
     * first exposure without an encoder, of the latest switch.
     */
    val lastCameraSwitchMs: Long? = null,
    /** Video frames dropped because their timestamp did not increase (after a switch). */
    val videoTimestampDrops: Long = 0,
    /** EIS/OIS/NR the camera's latest request used (SWIRL-112). */
    val cameraProcessing: CameraProcessing? = null,
)
