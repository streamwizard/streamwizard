package com.streamwizard.irl.settings

import android.content.Context
import androidx.core.content.edit

/**
 * The streamer's AAC audio bitrate (SWIRL-312): read when the microphone starts, so a change
 * applies from the next stream start, never live. The ingest's audio budget assumes the highest
 * step (`AUDIO_WIRE_BPS` in `crates/ingest/src/bitrate.rs`).
 */
object AudioBitrate {
    val STEPS_KBPS = listOf(96, 128, 160)
    const val DEFAULT_KBPS = 128

    /** A stored value as a valid step: unknown or missing values give the default. */
    fun normalize(stored: Int?): Int = stored?.takeIf { it in STEPS_KBPS } ?: DEFAULT_KBPS

    /** "128 kbps". */
    fun label(kbps: Int): String = "$kbps kbps"
}

/** Where the audio bitrate is saved; [loadKbps] always returns a valid step. */
interface AudioBitrateStore {
    fun loadKbps(): Int

    fun saveKbps(kbps: Int)
}

/** Keeps the value for the process only (tests, previews). */
class InMemoryAudioBitrate(private var kbps: Int? = null) : AudioBitrateStore {
    override fun loadKbps(): Int = AudioBitrate.normalize(kbps)

    override fun saveKbps(kbps: Int) {
        this.kbps = kbps
    }
}

/** App-private SharedPreferences file `swirl_audio_settings` (MODE_PRIVATE); writes are asynchronous. */
class SharedPreferencesAudioBitrate(context: Context) : AudioBitrateStore {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun loadKbps(): Int =
        AudioBitrate.normalize(if (prefs.contains(KEY)) prefs.getInt(KEY, AudioBitrate.DEFAULT_KBPS) else null)

    override fun saveKbps(kbps: Int) = prefs.edit { putInt(KEY, AudioBitrate.normalize(kbps)) }

    companion object {
        /** Reset settings (SWIRL-126) clears this file. */
        const val FILE = "swirl_audio_settings"
        private const val KEY = "audio_bitrate_kbps"
    }
}
