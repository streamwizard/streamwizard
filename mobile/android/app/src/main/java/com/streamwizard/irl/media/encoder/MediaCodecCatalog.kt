package com.streamwizard.irl.media.encoder

import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecCapabilities
import android.media.MediaCodecInfo.EncoderCapabilities
import android.media.MediaCodecList
import android.os.Build
import com.streamwizard.irl.media.VideoCodec

/** The device's HEVC / H.264 encoders from [MediaCodecList], in the platform's preference order. */
class MediaCodecCatalog : EncoderCatalog {

    override fun encoders(): List<EncoderDescriptor> =
        MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { it.isEncoder }
            .flatMap { info ->
                VideoCodec.entries.mapNotNull { codec ->
                    val type = info.supportedTypes.firstOrNull { it.equals(codec.mime, ignoreCase = true) }
                        ?: return@mapNotNull null
                    runCatching { PlatformEncoder(info, codec, info.getCapabilitiesForType(type)) }.getOrNull()
                }
            }

    private class PlatformEncoder(
        info: MediaCodecInfo,
        override val codec: VideoCodec,
        private val caps: CodecCapabilities,
    ) : EncoderDescriptor {
        override val name: String = info.name
        override val isHardware: Boolean = isHardwareEncoder(
            name = info.name,
            sdkInt = Build.VERSION.SDK_INT,
            isHardwareAccelerated = Build.VERSION.SDK_INT >= 29 && info.isHardwareAccelerated,
            isSoftwareOnly = Build.VERSION.SDK_INT >= 29 && info.isSoftwareOnly,
        )
        override val isAlias: Boolean = Build.VERSION.SDK_INT >= 29 && info.isAlias
        override val supportsCbr: Boolean =
            caps.encoderCapabilities?.isBitrateModeSupported(EncoderCapabilities.BITRATE_MODE_CBR) == true
        override val profiles: Set<Int> = caps.profileLevels.map { it.profile }.toSet()
        override val supportsLowLatency: Boolean =
            Build.VERSION.SDK_INT >= 30 && caps.isFeatureSupported(CodecCapabilities.FEATURE_LowLatency)

        override fun supports(width: Int, height: Int, frameRate: Int): Boolean =
            caps.videoCapabilities?.areSizeAndRateSupported(width, height, frameRate.toDouble()) == true

        override fun toString() = "$name (${codec.mime}, ${if (isHardware) "hw" else "sw"}${if (isAlias) ", alias" else ""})"
    }
}
