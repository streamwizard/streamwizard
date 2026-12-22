package com.streamwizard.irl.media.audio

import android.content.Context
import androidx.core.content.edit

/**
 * The streamer's microphone processing: input gain (SWIRL-116) and noise reduction. The platform
 * effects (`android.media.audiofx`) were removed in SWIRL-316: the S24's HAL never applied them
 * on our capture sources.
 */
data class MicProcessingSettings(
    val gainDb: Float = 0f,
    /** Our own RNNoise filter (SWIRL-301, [MicDenoise]); off by default. */
    val noiseReduction: Boolean = false,
) {
    /** With the gain clamped ([MicGain.clampDb]); what a store returns. */
    fun validated(): MicProcessingSettings = copy(gainDb = MicGain.clampDb(gainDb))
}

/** The saved [MicProcessingSettings], read by the stream controller at start. */
interface MicProcessingStore {
    fun load(): MicProcessingSettings

    fun save(settings: MicProcessingSettings)
}

class InMemoryMicProcessingStore(private var settings: MicProcessingSettings = MicProcessingSettings()) : MicProcessingStore {
    override fun load() = settings.validated()

    override fun save(settings: MicProcessingSettings) {
        this.settings = settings
    }
}

/** App-private SharedPreferences file [FILE]; defaults 0 dB and noise reduction off. */
class SharedPreferencesMicProcessingStore(context: Context) : MicProcessingStore {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun load() = MicProcessingSettings(
        gainDb = prefs.getFloat(KEY_GAIN, 0f),
        noiseReduction = prefs.getBoolean(KEY_NOISE_REDUCTION, false),
    ).validated()

    override fun save(settings: MicProcessingSettings) = prefs.edit {
        putFloat(KEY_GAIN, MicGain.clampDb(settings.gainDb))
        putBoolean(KEY_NOISE_REDUCTION, settings.noiseReduction)
    }

    companion object {
        /** Reset settings (SWIRL-126) clears this file. */
        const val FILE = "swirl_mic_processing"
        private const val KEY_GAIN = "gain_db"
        private const val KEY_NOISE_REDUCTION = "noise_reduction"
    }
}
