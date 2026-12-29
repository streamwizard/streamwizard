package com.streamwizard.irl.phone

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * [PhoneVoice] with the phone's own voice, in the phone's language, at the media volume (so in the
 * earbuds when they are in). It starts with the first text. Main thread; no text is logged.
 */
class SystemVoice(private val context: Context, private val onNoVoice: () -> Unit) : PhoneVoice {
    private var engine: TextToSpeech? = null
    private val main = ContextCompat.getMainExecutor(context)
    private var ready = false
    private val waiting = ArrayDeque<String>()

    override fun say(text: String) {
        // Somebody spams it: the oldest that wait go, so it doesn't talk for minutes.
        if (waiting.size >= MAX_WAITING) waiting.removeFirst()
        waiting.addLast(text)
        if (engine == null) start() else if (ready && engine?.isSpeaking != true) next()
    }

    /** Sign-out: quiet at once. */
    fun stop() {
        waiting.clear()
        engine?.stop()
    }

    private fun start() {
        engine = TextToSpeech(context) { status -> main.execute { started(status == TextToSpeech.SUCCESS) } }
    }

    private fun started(ok: Boolean) {
        if (!ok) return broken("the voice did not start")
        engine?.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        engine?.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) = Unit
                override fun onDone(utteranceId: String) = main.execute(::next)
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String) = main.execute(::next)
            },
        )
        ready = true
        next()
    }

    /** One at a time, so those that wait are still ours to drop. */
    private fun next() {
        val text = waiting.removeFirstOrNull() ?: return
        if (engine?.speak(text, TextToSpeech.QUEUE_ADD, null, "workflow") != TextToSpeech.SUCCESS) broken("the voice refused")
    }

    /** The next text tries a new one. */
    private fun broken(why: String) {
        Log.w("SwirlVoice", why)
        waiting.clear()
        engine?.shutdown()
        engine = null
        ready = false
        onNoVoice()
    }

    private companion object {
        const val MAX_WAITING = 5
    }
}
