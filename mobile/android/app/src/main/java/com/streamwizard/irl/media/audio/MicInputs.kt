package com.streamwizard.irl.media.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * The microphone for the stream test screen (SWIRL-197): the running capture's routed input
 * ([ActiveMic]) while one runs, else the input Android would likely route to now
 * ([guessInputRoute] over the attached inputs, updated when one is plugged in or out).
 */
fun activeMicFlow(context: Context): Flow<MicDevice?> =
    combine(ActiveMic.device, attachedInputGuess(context.applicationContext)) { routed, guess -> routed ?: guess }.distinctUntilChanged()

private fun attachedInputGuess(context: Context): Flow<MicDevice?> = callbackFlow {
    val audio = context.getSystemService(AudioManager::class.java)
    if (audio == null) {
        trySend(null)
        awaitClose {}
        return@callbackFlow
    }
    fun emitNow() {
        trySend(guessInputRoute(audio.getDevices(AudioManager.GET_DEVICES_INPUTS).map(MicDevice::of)))
    }
    // Registering reports every attached device once more through onAudioDevicesAdded.
    val callback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) = emitNow()

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) = emitNow()
    }
    emitNow()
    audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
    awaitClose { audio.unregisterAudioDeviceCallback(callback) }
}.distinctUntilChanged()
