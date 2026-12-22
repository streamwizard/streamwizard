package com.streamwizard.irl.settings

import android.content.Context
import com.streamwizard.irl.media.encoder.CodecPreference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DestinationTest {
    private val context = RuntimeEnvironment.getApplication()
    private val file = context.getSharedPreferences(SharedPreferencesStreamSettings.FILE, Context.MODE_PRIVATE)

    @Test
    fun `settings stored before SWIRL-388 move to StreamWizard with every value kept`() {
        // What a build with SWIRL-374 wrote: global keys, next to settings that stay global.
        file.edit()
            .putInt("stream_delay_ms", 7_500)
            .putInt("max_video_bitrate_kbps", 3_000)
            .putString("video_codec", "HEVC")
            .putString("video_resolution", "P720")
            .putString("video_frame_rate", "FPS30")
            .putString("ingest_region", "eu-west")
            .commit()

        val settings = SharedPreferencesStreamSettings(context)
        val regions = SharedPreferencesIngestRegions(context)

        assertEquals(7_500, regions.loadStreamDelayMs())
        assertEquals(3_000, settings.loadMaxBitrateKbps())
        assertEquals(
            VideoFormat(VideoResolution.P720, VideoFrameRate.FPS30, CodecPreference.HEVC),
            settings.loadVideoFormat(),
        )
        assertEquals("eu-west", regions.loadRegion())
        for (old in listOf("stream_delay_ms", "max_video_bitrate_kbps", "video_codec")) {
            assertFalse("$old moved", file.contains(old))
        }
        assertEquals(7_500, file.getInt("dest.streamwizard.stream_delay_ms", 0))
        assertEquals(3_000, file.getInt("dest.streamwizard.max_video_bitrate_kbps", 0))
        assertEquals("HEVC", file.getString("dest.streamwizard.video_codec", null))

        // A second start migrates nothing and changes nothing; new saves go to the destination.
        settings.saveMaxBitrateKbps(8_000)
        assertEquals(8_000, SharedPreferencesStreamSettings(context).loadMaxBitrateKbps())
        assertEquals(7_500, SharedPreferencesIngestRegions(context).loadStreamDelayMs())
        assertEquals(8_000, file.getInt("dest.streamwizard.max_video_bitrate_kbps", 0))
    }

    @Test
    fun `nothing stored gives the defaults`() {
        assertEquals(StreamDelay.DEFAULT_MS, SharedPreferencesIngestRegions(context).loadStreamDelayMs())
        assertEquals(null, SharedPreferencesStreamSettings(context).loadMaxBitrateKbps())
        assertEquals(VideoFormat(), SharedPreferencesStreamSettings(context).loadVideoFormat())
    }

    @Test
    fun `a value already under the destination key wins over a stale global one`() {
        file.edit().putInt("dest.streamwizard.max_video_bitrate_kbps", 4_000).putInt("max_video_bitrate_kbps", 2_000).commit()
        assertEquals(4_000, SharedPreferencesStreamSettings(context).loadMaxBitrateKbps())
        assertFalse(file.contains("max_video_bitrate_kbps"))
    }
}
