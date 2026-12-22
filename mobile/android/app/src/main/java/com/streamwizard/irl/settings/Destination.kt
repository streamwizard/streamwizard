package com.streamwizard.irl.settings

import android.content.SharedPreferences

/**
 * Where a stream goes (SWIRL-388). Only StreamWizard, our ingest, for now; other SRT/SRTLA
 * servers come later (§14). Settings that will differ per server are stored under the
 * destination's keys in the `stream_settings` file: stream delay, max video bitrate, codec.
 * Later encoder fields (rate mode, keyframe interval, audio rate/channels) go here too.
 */
enum class Destination(val id: String) {
    STREAMWIZARD("streamwizard");

    /** The stored key of setting [name] for this destination. */
    fun key(name: String): String = "dest.$id.$name"

    companion object {
        // shortcut: one destination, always the one in use; choose per stream when a second one is added.
        val CURRENT = STREAMWIZARD

        const val DELAY_MS = "stream_delay_ms"
        const val MAX_BITRATE_KBPS = "max_video_bitrate_kbps"
        const val CODEC = "video_codec"
        const val AUTO_GROW = "auto_grow_delay"

        /** Before SWIRL-388 these were global keys with the same name. */
        private val PER_DESTINATION = listOf(DELAY_MS, MAX_BITRATE_KBPS, CODEC)

        /**
         * Moves the old global values to StreamWizard's keys, keeping every value. A no-op once
         * they moved; a value already under the new key wins over an old one.
         */
        fun migrate(prefs: SharedPreferences) {
            val old = prefs.all.filterKeys { it in PER_DESTINATION }
            if (old.isEmpty()) return
            val e = prefs.edit()
            for ((name, value) in old) {
                val key = STREAMWIZARD.key(name)
                if (!prefs.contains(key)) {
                    when (value) {
                        is Int -> e.putInt(key, value)
                        is String -> e.putString(key, value)
                        else -> continue // not a type these settings were stored as: leave it
                    }
                }
                e.remove(name)
            }
            e.apply()
        }
    }
}
