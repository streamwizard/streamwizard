package com.streamwizard.irl.stream

import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.audio.MicGain
import com.streamwizard.irl.media.audio.MicProcessingSettings
import kotlinx.coroutines.flow.update

// Mic gain, level and noise reduction of [StreamController] (SWIRL-116). Like the mute, they are
// the controller's: saved on the phone, applied at every start and live.

/**
 * The microphone input gain, dB (clamped to [MicGain.MIN_DB]..[MicGain.MAX_DB]). Saved at once;
 * while live it ramps in over one audio chunk (no clicks, no gap). Main thread.
 */
fun StreamController.setMicGainDb(db: Float) {
    updateMicProcessing(_state.value.micProcessing.copy(gainDb = MicGain.clampDb(db)))
}

/** Noise reduction (SWIRL-301). Saved at once; applied live, its delay compensated in the audio timestamps. Main thread. */
fun StreamController.setNoiseReduction(on: Boolean) {
    if (updateMicProcessing(_state.value.micProcessing.copy(noiseReduction = on))) log("noise reduction ${if (on) "on" else "off"}")
}

/** Reset settings (SWIRL-126): gain and noise reduction back to the defaults, saved and applied. Main thread. */
fun StreamController.resetMicProcessing() {
    updateMicProcessing(MicProcessingSettings())
}

/** The mic level since the previous call, for a ~15 Hz meter; null without running audio. Any thread. */
fun StreamController.micLevel(): AudioLevel? = pipeline.micLevel()

/** Sets the saved gain and noise reduction on the pipeline (control thread, before every start). */
internal fun StreamController.applyMicProcessing() {
    val s = _state.value.micProcessing
    pipeline.setMicGainDb(s.gainDb)
    pipeline.setNoiseReduction(s.noiseReduction)
}

/** Saves, publishes and applies [s]; false when nothing changed. */
private fun StreamController.updateMicProcessing(s: MicProcessingSettings): Boolean {
    if (s == _state.value.micProcessing) return false
    micProcessingStore.save(s)
    _state.update { it.copy(micProcessing = s) }
    applyMicProcessing()
    return true
}
