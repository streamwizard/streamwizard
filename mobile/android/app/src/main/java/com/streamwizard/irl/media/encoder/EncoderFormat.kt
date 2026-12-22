package com.streamwizard.irl.media.encoder

import android.media.MediaCodec
import android.media.MediaCodecInfo.CodecCapabilities
import android.media.MediaCodecInfo.EncoderCapabilities
import android.media.MediaFormat

/** `MediaFormat.KEY_MAX_B_FRAMES` (API 29); the key string is honoured by some older encoders too. */
internal const val KEY_MAX_B_FRAMES = "max-bframes"

/** The MediaFormat [settings] configure the encoder with on [sdkInt]. */
internal fun encoderMediaFormat(settings: EncoderSettings, sdkInt: Int): MediaFormat = with(settings) {
    MediaFormat.createVideoFormat(codec.mime, width, height).apply {
        setInteger(MediaFormat.KEY_COLOR_FORMAT, CodecCapabilities.COLOR_FormatSurface)
        setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps)
        setInteger(
            MediaFormat.KEY_BITRATE_MODE,
            when (bitrateMode) {
                BitrateMode.CBR -> EncoderCapabilities.BITRATE_MODE_CBR
                BitrateMode.VBR -> EncoderCapabilities.BITRATE_MODE_VBR
            },
        )
        setInteger(MediaFormat.KEY_FRAME_RATE, frameRate)
        setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, keyframeIntervalSec)
        profile?.let { setInteger(MediaFormat.KEY_PROFILE, it) }
        setInteger(KEY_MAX_B_FRAMES, maxBFrames)
        if (realtimePriority) setInteger(MediaFormat.KEY_PRIORITY, 0)
        if (lowLatency && sdkInt >= 30) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        if (operatingRate) setInteger(MediaFormat.KEY_OPERATING_RATE, frameRate)
    }
}

/** The keys the SWIRL-476 `cfg` line reads back from the configured codec, with their short names. */
private val READ_BACK = listOf(
    MediaFormat.KEY_BITRATE_MODE to "got_mode",
    MediaFormat.KEY_BIT_RATE to "got_bitrate",
    MediaFormat.KEY_PRIORITY to "got_prio",
    MediaFormat.KEY_LOW_LATENCY to "got_lowlat",
    MediaFormat.KEY_OPERATING_RATE to "got_oprate",
    MediaFormat.KEY_I_FRAME_INTERVAL to "got_iframe",
    MediaFormat.KEY_FRAME_RATE to "got_fps",
)

/**
 * What the codec really got after `configure` (SWIRL-476): each [READ_BACK] key as `name=in/out`,
 * from its input and output format, `-` where that format does not carry the key.
 */
internal fun describeConfigured(input: MediaFormat?, output: MediaFormat?): String =
    READ_BACK.joinToString(" ") { (key, name) -> "$name=${input.valueOf(key)}/${output.valueOf(key)}" }

private fun MediaFormat?.valueOf(key: String): String {
    if (this == null || !containsKey(key)) return "-"
    // Int, Long or Float depending on the codec: try each, never throw.
    return runCatching { getInteger(key).toString() }
        .recoverCatching { getLong(key).toString() }
        .recoverCatching { getFloat(key).toString() }
        .getOrDefault("?")
}

/** The `cfg` line's encoder part (SWIRL-476): what was asked, then what the codec reports it got. */
internal fun encoderConfigLine(name: String, s: EncoderSettings, codec: MediaCodec): String {
    val got = runCatching { describeConfigured(codec.inputFormat, codec.outputFormat) }.getOrDefault("got=unavailable")
    return "codec=$name mime=${s.codec.mime} size=${s.width}x${s.height}@${s.frameRate} bitrate=${s.bitrateBps} " +
        "mode=${s.bitrateMode} profile=${s.profileName.replace(' ', '_')} prio_rt=${s.realtimePriority} " +
        "lowlat=${s.lowLatency} oprate=${s.operatingRate} iframe_s=${s.keyframeIntervalSec} $got"
}
