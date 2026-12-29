package com.streamwizard.irl.phone

import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipState
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.stream.StreamState
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** The stream as [PhoneActions] uses it. */
interface PhoneStream {
    val state: StateFlow<StreamState>
    fun setMicMuted(muted: Boolean)
    /** What the mic does once the cover that is on goes off; it stays muted until then. */
    fun setMutedAfterCover(muted: Boolean)
    fun setCover(cover: StreamCover)
}

/** What the phone does for a workflow's sake outside the stream. */
interface PhoneAlerts {
    fun alert(sound: Boolean, buzz: Boolean)
}

/** Reads text out loud, one after the other. */
fun interface PhoneVoice {
    fun say(text: String)
}

/**
 * What workflows change on this phone, all but the photo ([StreamPhoto]). Main thread, like [scope].
 *
 * Privacy goes first: a workflow, which a viewer may have started, puts the privacy screen on but
 * never takes it off, and never unmutes the mic behind it.
 *
 * [scope] posts and does not run at once ([Held]).
 */
class PhoneActions(
    private val stream: PhoneStream,
    private val camera: CameraControl,
    private val pip: PipControl,
    private val messages: PhoneMessages,
    private val alerts: PhoneAlerts,
    private val voice: PhoneVoice,
    private val scope: CoroutineScope,
) {
    /** How far the camera of one side is zoomed in, in tenths: a zoom that comes back a hair off is the same one. */
    private data class Zoomed(val facing: Facing, val tenths: Int)

    // Without the mute of a cover: one that comes or goes meanwhile must not leave the mic open.
    private val mic = Held(stream.state.map(::mutedByStreamer), scope, ::setMuted)
    private val torch = Held(camera.state.map { it.torch }, scope, camera::setTorch)
    private val side = Held(combine(camera.state, pip.state, ::facing), scope, ::showSide)
    private val zoom = Held(camera.state.map(::zoomed), scope, ::zoomTo)
    private var blinking: Job? = null
    private var torchAfterBlink = false

    fun run(action: PhoneCommand.Action) = when (action) {
        is PhoneCommand.Message -> {
            messages.show(PhoneMessage(action.text, action.seconds))
            if (action.buzz) alerts.alert(sound = false, buzz = true)
            Unit
        }
        is PhoneCommand.Say -> voice.say(action.text)
        is PhoneCommand.Alert -> alerts.alert(action.sound, action.buzz)
        is PhoneCommand.Flashlight -> flashlight(action)
        is PhoneCommand.Camera -> camera(action)
        is PhoneCommand.Zoom -> zoom(action)
        is PhoneCommand.Microphone -> microphone(action)
        is PhoneCommand.Cover -> cover(action.cover)
        is PhoneCommand.SecondCamera -> secondCamera(action.change)
    }

    private fun microphone(action: PhoneCommand.Microphone) {
        val now = stream.state.value
        val muted = action.muted ?: !now.micMuted
        if (!muted && now.micMuted && now.cover == StreamCover.Privacy) return tell("A workflow wanted to unmute you. Your privacy screen is on, so you stay muted.")
        mic.change(mutedByStreamer(now), muted, action.backAfterS)
        // "Starting soon" muted it, not the streamer: this asks to be heard anyway.
        if (!muted) stream.setMicMuted(false)
    }

    private fun mutedByStreamer(state: StreamState) = if (state.cover == StreamCover.None) state.micMuted else state.mutedBeforeCover

    /** The mic is a cover's while that mutes it: then only what comes after it changes. */
    private fun setMuted(muted: Boolean) {
        val now = stream.state.value
        if (now.cover != StreamCover.None && now.micMuted) stream.setMutedAfterCover(muted) else stream.setMicMuted(muted)
    }

    private fun cover(next: StreamCover) {
        val now = stream.state.value.cover
        if (now == next) return
        if (now == StreamCover.Privacy) return tell("A workflow wanted to change your privacy screen. Only you can turn it off.")
        stream.setCover(next)
    }

    private fun camera(action: PhoneCommand.Camera) {
        val now = facing(camera.state.value, pip.state.value) ?: return tell(CAMERA_OFF)
        val to = action.to ?: if (now == Facing.FRONT) Facing.BACK else Facing.FRONT
        if (to != now && !pip.state.value.active && !camera.state.value.canFlip) return tell("A workflow wanted the other camera. This phone has only one.")
        side.change(now, to, action.backAfterS)
    }

    private fun facing(camera: CameraUiState, pip: PipState): Facing? = when {
        pip.active -> if (pip.settings.frontBig) Facing.FRONT else Facing.BACK
        else -> camera.selectedLens?.facing
    }

    /** With two cameras in the stream the pictures swap, like the live view's own button. */
    private fun showSide(to: Facing) {
        if (facing(camera.state.value, pip.state.value) == to) return
        if (pip.state.value.active) pip.swap() else camera.flip()
    }

    private fun zoom(action: PhoneCommand.Zoom) {
        val state = camera.state.value
        val now = zoomed(state) ?: return tell(CAMERA_OFF)
        if (!state.zoomSupport.canZoom) return tell("A workflow wanted to zoom. This camera can't.")
        zoom.change(now, now.copy(tenths = tenths(state.zoomSupport.clamp(action.zoom))), action.backAfterS)
    }

    private fun zoomed(state: CameraUiState): Zoomed? = state.selectedLens?.let { Zoomed(it.facing, tenths(state.zoom)) }

    private fun tenths(zoom: Float) = (zoom * 10).roundToInt()

    private fun zoomTo(to: Zoomed) = camera.zoomBy(to.tenths / 10f / camera.state.value.zoom)

    private fun flashlight(action: PhoneCommand.Flashlight) {
        val state = camera.state.value
        if (!state.torchSupported) {
            if (action.change != FlashlightChange.OFF) tell("A workflow wanted the flashlight. It only works with the back camera.")
            return
        }
        if (action.change == FlashlightChange.BLINK) return blink()
        val wasBlinking = blinking?.isActive == true
        blinking?.cancel()
        val now = if (wasBlinking) torchAfterBlink else state.torch
        val to = action.change.on ?: !now
        torch.change(now, to, action.backAfterS)
        if (wasBlinking) camera.setTorch(to)
    }

    private fun blink() {
        if (blinking?.isActive == true) return
        // On for a while only: after the blinks comes what came after that.
        torchAfterBlink = torch.cancel() ?: camera.state.value.torch
        blinking = scope.launch {
            repeat(BLINKS) {
                camera.setTorch(true)
                delay(BLINK_MS)
                camera.setTorch(false)
                delay(BLINK_MS)
            }
            if (torchAfterBlink) camera.setTorch(true)
        }
    }

    private fun secondCamera(change: SecondCameraChange) {
        val now = pip.state.value
        when (change) {
            SecondCameraChange.OFF -> if (now.on) pip.setEnabled(false)
            SecondCameraChange.SWAP -> if (now.active) pip.swap() else tell("A workflow wanted to swap your cameras. Only one is on.")
            SecondCameraChange.ON -> if (!now.on) {
                pip.setEnabled(true)
                val after = pip.state.value
                if (!after.on) tell("A workflow wanted a second camera. ${after.message ?: "It didn't start."}")
            }
        }
    }

    /** Why nothing happened. */
    private fun tell(why: String) = messages.show(PhoneMessage(why, WHY_S))

    private companion object {
        const val CAMERA_OFF = "A workflow wanted your camera. It isn't on."
        const val WHY_S = 5
        const val BLINKS = 4
        const val BLINK_MS = 250L
    }
}
