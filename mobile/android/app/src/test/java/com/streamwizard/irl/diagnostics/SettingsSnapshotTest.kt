package com.streamwizard.irl.diagnostics

import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-497: the settings part sends only allow-listed keys. */
class SettingsSnapshotTest {

    @Test
    fun `only allow-listed files and keys, never keys, tokens or overrides`() {
        val files = mapOf(
            "stream_settings" to mapOf(
                "dest.streamwizard.max_video_bitrate_kbps" to 6000,
                "dest.streamwizard.stream_delay_ms" to 5000,
                "video_resolution" to "1080p",
                "link_limit_wifi" to 3000,
                "ingest_region" to "eu-west",
                "ingest_key_id" to "key-id-1",
                "ingest_regions_cache" to "[...]",
                "stream_key" to "swl-fake-stream-key-9f8e7d6c5b4a3928",
            ),
            "dev_ingest_override" to mapOf("ingest" to "srt://10.0.0.1:7000"),
            "swirl_secure_store" to mapOf("access_token" to "tok"),
            "overlays" to mapOf("list" to "https://overlay.example/?key=abc"),
            "screen_settings" to mapOf("chat_show_badges" to true, "privacy_scene_uuid" to "u-1", "privacy_scene_name" to "BRB"),
            DiagnosticsSettings.FILE to mapOf(DiagnosticsSettings.KEY_RECORD to true),
        )
        assertEquals(
            listOf(
                "stream_settings.dest.streamwizard.max_video_bitrate_kbps = 6000",
                "stream_settings.dest.streamwizard.stream_delay_ms = 5000",
                "stream_settings.ingest_region = eu-west",
                "stream_settings.link_limit_wifi = 3000",
                "stream_settings.video_resolution = 1080p",
                "screen_settings.chat_show_badges = true",
                "screen_settings.privacy_scene_name = BRB",
                "swirl_diagnostics.record = true",
            ),
            SettingsSnapshot.lines(files),
        )
    }
}
