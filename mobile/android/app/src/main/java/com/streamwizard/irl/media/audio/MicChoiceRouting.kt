package com.streamwizard.irl.media.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioRecord
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Applies the mic choice (SWIRL-115) to one `AudioRecord`: [start] (before `startRecording`)
 * prefers the chosen input (`setPreferredDevice`; for Bluetooth also `setCommunicationDevice`,
 * API 31+, so the headset's mic link comes up, retried at every refresh until it holds) and then
 * follows plug/unplug through an `AudioDeviceCallback` without restarting the recording.
 * [onRoute] (from [AudioRouteWatcher]: the routed device at start and at every change) sets
 * [MicNotice] while the routed input is not the chosen external mic. Only the newest routing
 * (token from [MicNotice.owner]) writes the notice or the communication device, so an old capture
 * thread that stops late cannot clear the next run's. [stop] (before `release`) clears both.
 * Logs device types only.
 */
class MicChoiceRouting(
    context: Context,
    private val record: AudioRecord,
    private val choice: MicChoice,
    source: Int,
    private val tag: String,
) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val tracker = PreferredInputTracker<AudioDeviceInfo>(choice, { it.type }, { it.id }, audioSourceName(source), { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) it.address else "" })
    private val notices = MicNoticeTracker(choice)
    private val token = MicNotice.owner.claim()
    private var preferred: AudioDeviceInfo? = null
    private var notice: String? = null
    private var stopped = false

    private val callback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) = refresh()

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) = refresh()
    }

    fun start() {
        if (audio == null) return
        refresh()
        // Registering also fires onAudioDevicesAdded once with every attached device.
        if (choice != MicChoice.AUTO) audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
    }

    /** The routed input changed (or capture started): the notice follows it. Any thread. */
    @Synchronized
    fun onRoute(device: MicDevice?) {
        if (stopped || !MicNotice.owner.isCurrent(token)) return
        val next = notices.onRoute(device?.type)
        if (next != notice) Log.i(tag, "mic choice ${choice.name}: ${next ?: "notice cleared, routed ${device?.let { audioDeviceTypeName(it.type) }}"}")
        notice = next
        MicNotice.set(token, next)
        retryCommunication()
    }

    @Synchronized
    fun stop() {
        if (audio == null || stopped) return
        stopped = true
        audio.unregisterAudioDeviceCallback(callback)
        if (!MicNotice.owner.isCurrent(token)) return // a newer run owns the notice and the communication device
        if (MicNotice.owner.communicationSet && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { audio.clearCommunicationDevice() }
            MicNotice.owner.communicationSet = false
            Log.i(tag, "mic choice: communication device cleared")
        }
        MicNotice.set(token, null)
    }

    @Synchronized
    private fun refresh() {
        if (stopped || audio == null) return
        val update = tracker.onInputs(audio.getDevices(AudioManager.GET_DEVICES_INPUTS).toList())
        if (update != null) {
            Log.i(tag, update.log)
            preferred = update.device
            if (!record.setPreferredDevice(update.device)) Log.w(tag, "mic choice: setPreferredDevice refused")
        }
        retryCommunication()
    }

    /** Bluetooth: (re)sets the communication device while it does not hold (outside the tracker's change gate). */
    private fun retryCommunication() {
        val am = audio ?: return
        val input = preferred ?: return
        if (choice != MicChoice.BLUETOOTH || Build.VERSION.SDK_INT < Build.VERSION_CODES.S || stopped) return
        if (!MicNotice.owner.isCurrent(token)) return
        val owner = MicNotice.owner
        val target = communicationTarget(
            input.type, input.address, am.availableCommunicationDevices, { it.type }, { it.address },
            am.communicationDevice?.type, owner.communicationSet,
        ) ?: run {
            if (!owner.communicationSet || am.communicationDevice?.type != input.type) {
                Log.w(tag, "mic choice: no ${audioDeviceTypeName(input.type)} communication device yet")
            }
            return
        }
        val ok = runCatching { am.setCommunicationDevice(target) }.getOrDefault(false)
        if (ok) owner.communicationSet = true
        Log.i(tag, "mic choice: communication device ${audioDeviceTypeName(target.type)} ${if (ok) "set" else "refused, retried at the next change"}")
    }
}
