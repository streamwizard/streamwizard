package com.streamwizard.irl.media.audio

import android.content.Context
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import androidx.core.content.edit

/**
 * Which microphone the stream uses (SWIRL-115). [AUTO] is the behaviour before the setting:
 * `CAMCORDER` and Android's own routing (an attached USB or wired mic before the phone's).
 */
enum class MicChoice(val label: String) {
    AUTO("Automatic"),
    PHONE_CAMCORDER("Phone mic (camcorder)"),
    PHONE_UNPROCESSED("Phone mic (unprocessed)"),
    WIRED_USB("Wired / USB mic"),
    BLUETOOTH("Bluetooth mic"),
    ;

    /** An external mic that can be absent: then the phone mic records and [MicNotice] says so. */
    val external: Boolean get() = this == WIRED_USB || this == BLUETOOTH

    /** For the notice: "Wired/USB", "Bluetooth". */
    val noticeName: String get() = if (this == BLUETOOTH) "Bluetooth" else "Wired/USB"
}

/**
 * The choices this phone offers: [MicChoice.PHONE_UNPROCESSED] only when the platform says it
 * supports `UNPROCESSED`, [MicChoice.BLUETOOTH] only from API 31 (`setCommunicationDevice`).
 */
fun availableMicChoices(sdkInt: Int, unprocessedSupported: Boolean): List<MicChoice> = MicChoice.entries.filter {
    when (it) {
        MicChoice.PHONE_UNPROCESSED -> unprocessedSupported
        MicChoice.BLUETOOTH -> sdkInt >= Build.VERSION_CODES.S
        else -> true
    }
}

fun availableMicChoices(context: Context): List<MicChoice> = availableMicChoices(Build.VERSION.SDK_INT, unprocessedSupported(context))

/** `AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED` is "true". */
fun unprocessedSupported(context: Context): Boolean =
    context.getSystemService(AudioManager::class.java)?.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"

/**
 * The `AudioRecord` source for [choice]: `UNPROCESSED` when chosen and supported, `MIC` for
 * Bluetooth (the policy never routes `CAMCORDER` to a headset's SCO mic by itself), else `CAMCORDER`.
 */
fun audioSourceFor(choice: MicChoice, unprocessedSupported: Boolean): Int = when {
    choice == MicChoice.PHONE_UNPROCESSED && unprocessedSupported -> MediaRecorder.AudioSource.UNPROCESSED
    choice == MicChoice.BLUETOOTH -> MediaRecorder.AudioSource.MIC
    else -> MediaRecorder.AudioSource.CAMCORDER
}

/** [audioSourceFor] on this phone; logs the fallback when `UNPROCESSED` was chosen but is not supported. */
fun audioSourceFor(context: Context, choice: MicChoice, log: (String) -> Unit): Int {
    val supported = choice == MicChoice.PHONE_UNPROCESSED && unprocessedSupported(context)
    if (choice == MicChoice.PHONE_UNPROCESSED && !supported) log("mic choice: UNPROCESSED not supported, using CAMCORDER")
    return audioSourceFor(choice, supported)
}

fun audioSourceName(source: Int): String = when (source) {
    MediaRecorder.AudioSource.CAMCORDER -> "CAMCORDER"
    MediaRecorder.AudioSource.UNPROCESSED -> "UNPROCESSED"
    MediaRecorder.AudioSource.MIC -> "MIC"
    else -> "source $source"
}

/** The saved mic choice (SWIRL-115), read by the encoder at every start. */
interface MicChoiceSettings {
    var choice: MicChoice
}

class InMemoryMicChoiceSettings(override var choice: MicChoice = MicChoice.AUTO) : MicChoiceSettings

/** App-private SharedPreferences file `swirl_mic_choice`: the enum name; default [MicChoice.AUTO]. */
class SharedPreferencesMicChoiceSettings(context: Context) : MicChoiceSettings {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override var choice: MicChoice
        get() = prefs.getString(KEY, null)?.let { name -> MicChoice.entries.firstOrNull { it.name == name } } ?: MicChoice.AUTO
        set(value) = prefs.edit { putString(KEY, value.name) }

    private companion object {
        const val FILE = "swirl_mic_choice"
        const val KEY = "choice"
    }
}
