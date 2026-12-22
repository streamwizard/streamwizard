package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.VideoCodec

/** One encoder as the platform lists it; the platform side is [MediaCodecCatalog]. */
interface EncoderDescriptor {
    val name: String
    val codec: VideoCodec
    val isHardware: Boolean

    /** API 29+: an alias of another codec (listed twice); never selected. */
    val isAlias: Boolean
    val supportsCbr: Boolean

    /** `MediaCodecInfo.CodecProfileLevel` profile constants the encoder lists. */
    val profiles: Set<Int>
    val supportsLowLatency: Boolean

    fun supports(width: Int, height: Int, frameRate: Int): Boolean
}

/** Source of [EncoderDescriptor]s, in the platform's preference order. */
fun interface EncoderCatalog {
    fun encoders(): List<EncoderDescriptor>
}

data class EncoderRequest(
    val width: Int,
    val height: Int,
    val frameRate: Int = DEFAULT_FRAME_RATE,
    val bitrateBps: Int = DEFAULT_BITRATE_BPS,
    val keyframeIntervalSec: Int = DEFAULT_KEYFRAME_INTERVAL_SEC,
    /** Debug builds only: allow a software encoder when no hardware one fits. */
    val allowSoftware: Boolean = false,
    /** The streamer's codec setting (SWIRL-117). */
    val codec: CodecPreference = CodecPreference.AUTO,
) {
    companion object {
        const val DEFAULT_FRAME_RATE = 30
        const val DEFAULT_BITRATE_BPS = 6_000_000
        const val DEFAULT_KEYFRAME_INTERVAL_SEC = 2
    }
}

/** Which codecs [selectEncoder] may pick, in order (SWIRL-117): Auto is HEVC, else H.264. */
enum class CodecPreference(val label: String, val order: List<VideoCodec>) {
    AUTO("Auto", listOf(VideoCodec.HEVC, VideoCodec.H264)),
    H264("H.264", listOf(VideoCodec.H264)),
    HEVC("HEVC", listOf(VideoCodec.HEVC)),
}

enum class BitrateMode { CBR, VBR }

/** Everything the encoder is configured with; [MediaCodecVideoEncoder] maps it to a MediaFormat. */
data class EncoderSettings(
    val codec: VideoCodec,
    val width: Int,
    val height: Int,
    val frameRate: Int,
    val bitrateBps: Int,
    val bitrateMode: BitrateMode,
    val keyframeIntervalSec: Int,
    /** Null: the encoder's default profile. */
    val profile: Int?,
    val profileName: String,
    val lowLatency: Boolean,
    val maxBFrames: Int = 0,
    val realtimePriority: Boolean = true,
    /** SWIRL-476 test switch: `KEY_OPERATING_RATE` = [frameRate]; off (unset) by default. */
    val operatingRate: Boolean = false,
) {
    /** The same settings without an explicit profile (fallback when configure rejects it). */
    fun withoutProfile() = copy(profile = null, profileName = "encoder default")
}

sealed interface EncoderChoice {
    data class Selected(
        val encoder: EncoderDescriptor,
        val settings: EncoderSettings,
    ) : EncoderChoice {
        val isSoftwareOverride get() = !encoder.isHardware
    }

    data class NoEncoder(val reason: String) : EncoderChoice
}

/** `MediaCodecInfo.CodecProfileLevel` values (stable platform constants). */
object Profiles {
    const val AVC_BASELINE = 0x01
    const val AVC_MAIN = 0x02
    const val AVC_HIGH = 0x08
    const val HEVC_MAIN = 0x01
}

/**
 * Picks the encoder: hardware HEVC, else hardware H.264 (or only the codec of
 * [EncoderRequest.codec]), at the requested size and frame rate.
 * Software encoders are never chosen unless [EncoderRequest.allowSoftware] (a debug-only
 * override) is set, and then only after every hardware option failed.
 */
fun selectEncoder(encoders: List<EncoderDescriptor>, request: EncoderRequest, sdkInt: Int): EncoderChoice {
    val codecOrder = request.codec.order
    val codecs = codecOrder.joinToString("/") { it.label }
    fun pick(hardware: Boolean): EncoderDescriptor? = codecOrder.firstNotNullOfOrNull { codec ->
        encoders.firstOrNull {
            it.codec == codec && !it.isAlias && it.isHardware == hardware &&
                it.supports(request.width, request.height, request.frameRate)
        }
    }

    val chosen = pick(hardware = true) ?: if (request.allowSoftware) pick(hardware = false) else null
    if (chosen == null) {
        val hw = encoders.filter { it.isHardware && !it.isAlias && it.codec in codecOrder }
        val reason = if (hw.isEmpty()) {
            "No hardware $codecs encoder on this device"
        } else {
            "No hardware $codecs encoder supports ${request.width}x${request.height}@${request.frameRate} " +
                "(hardware: ${hw.joinToString { it.name }})"
        }
        return EncoderChoice.NoEncoder(reason)
    }
    return EncoderChoice.Selected(chosen, settingsFor(chosen, request, sdkInt))
}

/**
 * The settings for [encoder]: CBR when supported (else VBR), HEVC Main, H.264 High (else Main),
 * no B-frames, realtime priority, low latency only where the encoder lists the feature (API 30+).
 */
fun settingsFor(encoder: EncoderDescriptor, request: EncoderRequest, sdkInt: Int): EncoderSettings {
    val (profile, profileName) = when (encoder.codec) {
        VideoCodec.HEVC ->
            if (Profiles.HEVC_MAIN in encoder.profiles) Profiles.HEVC_MAIN to "Main" else null to "encoder default"
        VideoCodec.H264 -> when {
            Profiles.AVC_HIGH in encoder.profiles -> Profiles.AVC_HIGH to "High"
            Profiles.AVC_MAIN in encoder.profiles -> Profiles.AVC_MAIN to "Main"
            else -> null to "encoder default"
        }
    }
    return EncoderSettings(
        codec = encoder.codec,
        width = request.width,
        height = request.height,
        frameRate = request.frameRate,
        bitrateBps = request.bitrateBps,
        bitrateMode = if (encoder.supportsCbr) BitrateMode.CBR else BitrateMode.VBR,
        keyframeIntervalSec = request.keyframeIntervalSec,
        profile = profile,
        profileName = profileName,
        lowLatency = sdkInt >= 30 && encoder.supportsLowLatency,
    )
}

/**
 * Whether an encoder is hardware. On API 29+ the platform says so (`isHardwareAccelerated` and
 * not `isSoftwareOnly`); before that, only the name tells. Known software names are excluded
 * on every API level, in case a device mislabels one.
 */
fun isHardwareEncoder(name: String, sdkInt: Int, isHardwareAccelerated: Boolean, isSoftwareOnly: Boolean): Boolean {
    if (isKnownSoftwareName(name)) return false
    return if (sdkInt >= 29) isHardwareAccelerated && !isSoftwareOnly else true
}

fun isKnownSoftwareName(name: String): Boolean {
    val n = name.lowercase()
    return n.startsWith("omx.google.") || n.startsWith("c2.android.") || n.startsWith("c2.google.") ||
        n.startsWith("omx.ffmpeg.") || n.contains(".sw.") || n.endsWith(".sw")
}
