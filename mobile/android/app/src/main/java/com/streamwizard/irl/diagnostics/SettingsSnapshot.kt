package com.streamwizard.irl.diagnostics

/**
 * The "Settings" part of a diagnostics send (SWIRL-497): saved settings values, only through
 * this explicit allow-list of prefs files and keys. Never the stream key, ingest key or its id,
 * tokens, overlay URLs, the dev ingest override, mic device ids or anything from the sign-in
 * store: those files and keys are simply not listed. Pure: the JVM tests run it.
 */
object SettingsSnapshot {
    private fun keys(vararg k: String) = k.map { Regex(Regex.escape(it)) }

    /** Prefs file name to the keys that may be sent. */
    val ALLOWED: Map<String, List<Regex>> = mapOf(
        "stream_settings" to keys("video_resolution", "video_frame_rate", "ingest_region", "link_limit_when_alone") + listOf(
            Regex("""dest\.[a-z0-9_-]+\.(stream_delay_ms|max_video_bitrate_kbps|video_codec|auto_grow_delay)"""),
            Regex("""link_limit_[a-z_]+"""),
        ),
        "swirl_camera" to keys(
            "start_lens", "mirror_front_preview", "volume_keys_zoom", "volume_keys", "keep_zoom_on_switch", "orientation_lock",
            "white_balance", "anti_flicker", "electronic_stabilization", "optical_stabilization", "noise_reduction", "infinity_focus",
        ),
        "swirl_mic_choice" to keys("choice"),
        "swirl_mic_processing" to keys("gain_db", "noise_reduction"),
        "swirl_audio_settings" to keys("audio_bitrate_kbps"),
        "screen_settings" to keys(
            "keep_screen_on", "framing_guides", "touch_lock_while_live", "temperature_fahrenheit", "chat_on_live_view",
            "hide_controls_after_s", "privacy_scene_name",
        ) + Regex("""chat_[a-z_]+"""),
        "recording_settings" to keys("record_on_phone"),
        "swirl_privacy" to keys("on"),
        "dev_screens" to keys("on"),
        DiagnosticsSettings.FILE to keys(DiagnosticsSettings.KEY_RECORD),
    )

    /** `<file>.<key> = <value>` for every allowed key in [files] (prefs file name to its `all` map), sorted. */
    fun lines(files: Map<String, Map<String, *>>): List<String> = ALLOWED.flatMap { (file, allowed) ->
        files[file].orEmpty()
            .filterKeys { key -> allowed.any { it.matches(key) } }
            .toSortedMap()
            .map { (key, value) -> "$file.$key = $value" }
    }
}
