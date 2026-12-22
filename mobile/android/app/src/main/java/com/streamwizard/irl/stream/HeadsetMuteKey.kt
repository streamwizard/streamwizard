package com.streamwizard.irl.stream

import android.content.Context
import android.content.Intent
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.util.Log
import android.view.KeyEvent

/**
 * What a headset or Bluetooth media key does to the mute state (SWIRL-114): the new muted
 * value, or null when the key is not ours (or a repeat / key-up, which would toggle twice).
 *
 * - Play/pause and the wired headset hook toggle.
 * - Play unmutes and pause mutes: Bluetooth headsets send the one that fits the playback state
 *   we report ([HeadsetMuteSession] reports "playing" while unmuted).
 */
fun headsetKeyMute(keyCode: Int, action: Int, repeatCount: Int, muted: Boolean): Boolean? {
    if (action != KeyEvent.ACTION_DOWN || repeatCount != 0) return null
    return when (keyCode) {
        KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> !muted
        KeyEvent.KEYCODE_MEDIA_PLAY -> false
        KeyEvent.KEYCODE_MEDIA_PAUSE -> true
        else -> null
    }
}

/**
 * A media session while the stream is live, so the headset's media key mutes and unmutes the
 * microphone (SWIRL-114, optional). Best effort: Android sends media keys to the session of the
 * app that most recently played audio, so when another app (music, video) played after the stream
 * started, the key goes there instead. During a phone call the hook key belongs to the call.
 * Main thread.
 */
class HeadsetMuteSession(context: Context, private val muted: () -> Boolean, private val setMuted: (Boolean) -> Unit) {
    private val session = MediaSession(context.applicationContext, TAG)

    init {
        session.setCallback(
            object : MediaSession.Callback() {
                override fun onMediaButtonEvent(mediaButtonIntent: Intent): Boolean {
                    val event = keyEventOf(mediaButtonIntent) ?: return false
                    val next = headsetKeyMute(event.keyCode, event.action, event.repeatCount, muted())
                    if (next == null) {
                        // Ours too (a key-up or repeat of a key we handle): swallow it.
                        return headsetKeyMute(event.keyCode, KeyEvent.ACTION_DOWN, 0, muted()) != null
                    }
                    Log.i(TAG, "headset key ${KeyEvent.keyCodeToString(event.keyCode)}: ${if (next) "mute" else "unmute"}")
                    setMuted(next)
                    return true
                }

                // Transport controls from a car or watch arrive here instead of as keys.
                override fun onPlay() = setMuted(false)

                override fun onPause() = setMuted(true)
            },
        )
    }

    private var reported: Boolean? = null

    /** Active and in step with [mutedNow]; cheap when nothing changed (called on every state update). */
    fun update(mutedNow: Boolean) {
        if (reported == mutedNow) return
        reported = mutedNow
        val playback = PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE)
            .setState(if (mutedNow) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
            .build()
        session.setPlaybackState(playback)
        if (!session.isActive) session.isActive = true
    }

    fun release() {
        session.isActive = false
        session.release()
    }

    private fun keyEventOf(intent: Intent): KeyEvent? =
        if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
        }

    private companion object {
        const val TAG = "SwirlHeadsetKey"
    }
}
