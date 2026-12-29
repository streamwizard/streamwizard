package com.streamwizard.irl.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the streamer hears and feels around a photo, as the step's settings ask. */
interface PhotoCues {
    /** Another number of the countdown. */
    fun tick(sound: Boolean, buzz: Boolean)
    /** The photo is taken. */
    fun taken(sound: Boolean, buzz: Boolean)
}

/**
 * [PhotoCues] on the phone. The sound plays at the media volume and the buzz is an alarm's, so both
 * also work on a phone that is set to silent: the streamer asked for them. A fault costs the cue only.
 */
class PhonePhotoCues(private val context: Context, private val scope: CoroutineScope) : PhotoCues, PhoneAlerts {
    private val beep by lazy { beepPcm() }
    private val shutter by lazy { shutterPcm() }
    private val alertPcm by lazy { alertPcm() }

    override fun tick(sound: Boolean, buzz: Boolean) = cue(sound, buzz, { beep }, VibrationEffect.createOneShot(TICK_MS, VibrationEffect.DEFAULT_AMPLITUDE))

    override fun taken(sound: Boolean, buzz: Boolean) = cue(sound, buzz, { shutter }, VibrationEffect.createOneShot(TAKEN_MS, VibrationEffect.DEFAULT_AMPLITUDE))

    /** To be noticed: three beeps, a long buzz. */
    override fun alert(sound: Boolean, buzz: Boolean) = cue(sound, buzz, { alertPcm }, VibrationEffect.createWaveform(ALERT_BUZZ, -1))

    private fun cue(sound: Boolean, buzz: Boolean, pcm: () -> ShortArray, effect: VibrationEffect) {
        if (buzz) runCatching { vibrate(effect) }.onFailure { Log.w(TAG, "no buzz", it) }
        if (sound) scope.launch(Dispatchers.Default) { runCatching { play(pcm()) }.onFailure { Log.w(TAG, "no sound", it) } }
    }

    private fun vibrate(effect: VibrationEffect) {
        val vibrator = if (Build.VERSION.SDK_INT >= 31) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            context.getSystemService(Vibrator::class.java)
        } ?: return
        if (Build.VERSION.SDK_INT >= 33) {
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
        } else {
            vibrator.vibrate(effect)
        }
    }

    private suspend fun play(pcm: ShortArray) {
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(CUE_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(pcm.size * Short.SIZE_BYTES)
            .build()
        try {
            track.write(pcm, 0, pcm.size)
            track.play()
            // A Bluetooth headset plays it a moment later.
            delay(pcm.size * 1_000L / CUE_RATE + LATE_MS)
        } finally {
            track.release()
        }
    }

    private companion object {
        const val TAG = "SwirlPhoto"
        const val TICK_MS = 60L
        const val TAKEN_MS = 180L
        const val LATE_MS = 500L
        /** Off and on in turn, ms. */
        val ALERT_BUZZ = longArrayOf(0, 300, 150, 300, 150, 500)
    }
}

internal const val CUE_RATE = 48_000

/** A short soft beep; faded in and out, so it doesn't tick. */
internal fun beepPcm(hz: Double = 880.0, ms: Int = 120): ShortArray {
    val n = CUE_RATE * ms / 1_000
    val fade = CUE_RATE / 100
    return ShortArray(n) { i -> pcm(sin(2 * PI * hz * i / CUE_RATE) * 0.5 * min(1.0, min(i, n - 1 - i).toDouble() / fade)) }
}

/** Three higher beeps. */
internal fun alertPcm(): ShortArray {
    val beep = beepPcm(hz = 1_320.0, ms = 160)
    val pause = ShortArray(CUE_RATE / 10)
    return beep + pause + beep + pause + beep
}

/** A camera's shutter: two short clicks of noise, open and close. */
internal fun shutterPcm(): ShortArray {
    val noise = Random(1)
    val close = CUE_RATE * 70 / 1_000
    return ShortArray(CUE_RATE * 160 / 1_000) { i ->
        val sinceClick = if (i < close) i else i - close
        pcm(noise.nextDouble(-1.0, 1.0) * 0.7 * exp(-sinceClick / (CUE_RATE * 0.012)))
    }
}

private fun pcm(level: Double): Short = (level.coerceIn(-1.0, 1.0) * Short.MAX_VALUE).toInt().toShort()
