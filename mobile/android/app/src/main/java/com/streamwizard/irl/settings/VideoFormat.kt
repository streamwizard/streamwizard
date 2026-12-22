package com.streamwizard.irl.settings

import android.content.Context
import com.streamwizard.irl.media.camera.CameraCapabilities
import com.streamwizard.irl.media.camera.CameraInventory
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.media.encoder.EncoderDescriptor
import com.streamwizard.irl.media.encoder.MediaCodecCatalog

enum class VideoResolution(val label: String, val size: VideoSize) {
    P720("720p", VideoSize(1280, 720)),
    P1080("1080p", VideoSize(1920, 1080)),
}

enum class VideoFrameRate(val label: String, val fps: Int) { FPS30("30 fps", 30), FPS60("60 fps", 60) }

/**
 * The streamer's video format (SWIRL-117): read at each stream start, never applied to a running
 * stream. The defaults are what the app did before the setting (1080p30, HEVC else H.264).
 */
data class VideoFormat(
    val resolution: VideoResolution = VideoResolution.P1080,
    val frameRate: VideoFrameRate = VideoFrameRate.FPS30,
    val codec: CodecPreference = CodecPreference.AUTO,
) {
    companion object {
        /** Stored enum names; unknown or missing ones give the default. */
        fun fromStored(resolution: String?, frameRate: String?, codec: String?): VideoFormat {
            val d = VideoFormat()
            return VideoFormat(
                VideoResolution.entries.firstOrNull { it.name == resolution } ?: d.resolution,
                // 60 fps saved by a test build before it was switched off (SWIRL-315) loads as 30.
                VideoFrameRate.entries.firstOrNull { it.name == frameRate && (FPS60_ENABLED || it != VideoFrameRate.FPS60) } ?: d.frameRate,
                CodecPreference.entries.firstOrNull { it.name == codec } ?: d.codec,
            )
        }
    }
}

/**
 * SWIRL-315: the OBS plugin falls behind at 1080p60 (rig A/V sync test, SWIRL-117), so 60 fps
 * stays off until that is fixed; the SRT output handles it.
 */
const val FPS60_ENABLED = false
const val FPS60_LATER = "60 fps comes later: the OBS plugin can't keep up with it yet."

/**
 * Why each choice cannot be used with the other two of the format it was made for
 * ([videoOptionSupport]); a choice not listed can be. [hidden]: choices the camera does not
 * have at all, not shown (SWIRL-302); they are not supported either.
 */
class VideoOptionSupport(
    private val reasons: Map<Enum<*>, String> = emptyMap(),
    private val hidden: Set<Enum<*>> = emptySet(),
) {
    fun reason(option: Enum<*>): String? = reasons[option]

    fun supported(option: Enum<*>): Boolean = option !in reasons

    fun offered(option: Enum<*>): Boolean = option !in hidden
}

/**
 * Which resolution, frame rate and codec choices work together with the other two choices of
 * [format] (SWIRL-117): the camera ([caps], null: not known, no camera check) must offer the
 * size and an fps range containing the rate (60 fps: the fixed [60,60] range, else it is
 * hidden, SWIRL-302), and a hardware encoder ([encoders], aliases skipped; software ones too
 * with [allowSoftware]) of the codec choice must take the size at the rate. No such encoder at
 * all (an emulator): the encoder is not known, no encoder check.
 */
fun videoOptionSupport(
    format: VideoFormat,
    encoders: List<EncoderDescriptor>,
    caps: CameraCapabilities?,
    allowSoftware: Boolean = false,
    fps60: Boolean = FPS60_ENABLED,
): VideoOptionSupport {
    val hw = encoders.filter { (allowSoftware || it.isHardware) && !it.isAlias }
    fun encoderReason(r: VideoResolution, f: VideoFrameRate, c: CodecPreference): String? =
        if (hw.isEmpty() || hw.any { it.codec in c.order && it.supports(r.size.width, r.size.height, f.fps) }) null
        else "No hardware ${c.order.joinToString("/") { it.label }} encoder for ${r.label}${f.fps}."
    val no60 = caps != null && !caps.hasFixed60Fps
    val reasons = buildMap<Enum<*>, String> {
        for (r in VideoResolution.entries) {
            val camera = if (caps != null && r.size !in caps.outputSizes) "The camera has no ${r.size}." else null
            (camera ?: encoderReason(r, format.frameRate, format.codec))?.let { put(r, it) }
        }
        for (f in VideoFrameRate.entries) {
            val camera = when {
                f == VideoFrameRate.FPS60 && no60 -> "The camera has no fixed 60 fps mode."
                caps != null && caps.fpsRanges.none { f.fps in it.lower..it.upper } -> "The camera has no ${f.fps} fps mode."
                else -> null
            }
            ((if (f == VideoFrameRate.FPS60 && !fps60) FPS60_LATER else null) ?: camera ?: encoderReason(format.resolution, f, format.codec))?.let { put(f, it) }
        }
        for (c in CodecPreference.entries) encoderReason(format.resolution, format.frameRate, c)?.let { put(c, it) }
    }
    return VideoOptionSupport(reasons, if (no60) setOf(VideoFrameRate.FPS60) else emptySet())
}

/**
 * [format] with each choice that does not work with the other two ([videoOptionSupport]) at its
 * default: codec first (Auto allows the most), then frame rate, then resolution, each checked
 * against the fallbacks before it. A later fallback that breaks an earlier choice gives the
 * default format (even when that is flagged too: the encoder choice then says why).
 */
fun usableVideoFormat(
    format: VideoFormat,
    encoders: List<EncoderDescriptor>,
    caps: CameraCapabilities?,
    allowSoftware: Boolean = false,
    fps60: Boolean = FPS60_ENABLED,
): VideoFormat {
    val d = VideoFormat()
    fun support(f: VideoFormat) = videoOptionSupport(f, encoders, caps, allowSoftware, fps60)
    var f = format
    if (!support(f).supported(f.codec)) f = f.copy(codec = d.codec)
    if (!support(f).supported(f.frameRate)) f = f.copy(frameRate = d.frameRate)
    if (!support(f).supported(f.resolution)) f = f.copy(resolution = d.resolution)
    val s = support(f)
    return if (s.supported(f.codec) && s.supported(f.frameRate) && s.supported(f.resolution)) f else d
}

/**
 * This phone's encoders and cameras, for [videoOptionSupport]: [capsFor] the camera the stream
 * starts on (SWIRL-302), else the back main camera. Blocking: not on the main thread.
 */
class VideoDevice(
    val encoders: List<EncoderDescriptor>,
    val backMain: CameraCapabilities?,
    private val cameras: Map<String, CameraCapabilities> = emptyMap(),
) {
    fun capsFor(cameraId: String?): CameraCapabilities? = cameraId?.let(cameras::get) ?: backMain

    companion object {
        /** Null when the encoder list cannot be read (then nothing is greyed out). */
        fun read(context: Context): VideoDevice? {
            val encoders = runCatching { MediaCodecCatalog().encoders() }.getOrNull() ?: return null
            val inv = runCatching { CameraInventory.cached(context) }.getOrNull()
            val main = inv?.lenses?.firstOrNull { it.facing == Facing.BACK && it.isMain }
            val cameras = inv?.cameras.orEmpty().mapNotNull { c -> c.caps?.let { c.id to it } }.toMap()
            return VideoDevice(encoders, main?.let { inv.capabilities(it.cameraId) }, cameras)
        }
    }
}
