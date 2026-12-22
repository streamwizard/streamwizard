package com.streamwizard.irl.media.encoder

import android.media.MediaCodecInfo.CodecCapabilities
import android.media.MediaCodecInfo.EncoderCapabilities
import android.media.MediaFormat
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.power.PipeBitrateMode
import com.streamwizard.irl.power.PipePower
import com.streamwizard.irl.power.withPipePower
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-476: the encoder's MediaFormat, per switch; the defaults must give exactly the keys from before the switches. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class EncoderFormatTest {
    private val today = EncoderSettings(
        codec = VideoCodec.HEVC, width = 1920, height = 1080, frameRate = 30, bitrateBps = 6_000_000,
        bitrateMode = BitrateMode.CBR, keyframeIntervalSec = 2, profile = 1, profileName = "Main", lowLatency = true,
    )

    private fun format(p: PipePower, sdk: Int = 35): Map<String, Any?> {
        val f = encoderMediaFormat(today.withPipePower(p), sdk)
        return f.keys.associateWith {
            when (f.getValueTypeForKey(it)) {
                MediaFormat.TYPE_INTEGER -> f.getInteger(it)
                MediaFormat.TYPE_STRING -> f.getString(it)
                else -> "type ${f.getValueTypeForKey(it)}"
            }
        }
    }

    @Test
    fun `defaults - exactly today's keys and values`() {
        val expected = mapOf(
            MediaFormat.KEY_MIME to "video/hevc",
            MediaFormat.KEY_WIDTH to 1920,
            MediaFormat.KEY_HEIGHT to 1080,
            MediaFormat.KEY_COLOR_FORMAT to CodecCapabilities.COLOR_FormatSurface,
            MediaFormat.KEY_BIT_RATE to 6_000_000,
            MediaFormat.KEY_BITRATE_MODE to EncoderCapabilities.BITRATE_MODE_CBR,
            MediaFormat.KEY_FRAME_RATE to 30,
            MediaFormat.KEY_I_FRAME_INTERVAL to 2,
            MediaFormat.KEY_PROFILE to 1,
            KEY_MAX_B_FRAMES to 0,
            MediaFormat.KEY_PRIORITY to 0,
            MediaFormat.KEY_LOW_LATENCY to 1,
        )
        assertEquals(expected, format(PipePower()))
        // Before API 30 no low-latency key, as before.
        assertEquals(expected - MediaFormat.KEY_LOW_LATENCY, format(PipePower(), sdk = 29))
    }

    @Test
    fun `each encoder switch changes only its key`() {
        val base = format(PipePower())
        assertEquals(base + (MediaFormat.KEY_BITRATE_MODE to EncoderCapabilities.BITRATE_MODE_VBR), format(PipePower(bitrateMode = PipeBitrateMode.VBR)))
        assertEquals(base, format(PipePower(bitrateMode = PipeBitrateMode.CBR)))
        assertEquals(base - MediaFormat.KEY_PRIORITY, format(PipePower(realtimePriority = false)))
        assertEquals(base - MediaFormat.KEY_LOW_LATENCY, format(PipePower(lowLatency = false)))
        assertEquals(base + (MediaFormat.KEY_OPERATING_RATE to 30), format(PipePower(operatingRate = true)))
        assertEquals(base + (MediaFormat.KEY_I_FRAME_INTERVAL to 3600), format(PipePower(keyframeIntervalS = 3600)))
    }

    @Test
    fun `read-back - in and out values, dash when missing`() {
        val input = MediaFormat().apply {
            setInteger(MediaFormat.KEY_BITRATE_MODE, 2)
            setFloat(MediaFormat.KEY_FRAME_RATE, 30f)
        }
        val line = describeConfigured(input, null)
        assertEquals(
            "got_mode=2/- got_bitrate=-/- got_prio=-/- got_lowlat=-/- got_oprate=-/- got_iframe=-/- got_fps=30.0/-",
            line,
        )
        assertFalse(line.contains(' ' + "null"))
    }
}
