package com.streamwizard.irl.stream

import com.streamwizard.irl.media.gl.StreamCover
import kotlinx.coroutines.flow.update

// Stream covers of [StreamController] (SWIRL-379): a card instead of the camera, the mic muted
// meanwhile. The pipeline follows [StreamState.cover] (wired in AppContainer).

/** The cover and the mute after the cover goes to [next] ([coverStep]). */
internal data class CoverStep(val cover: StreamCover, val mutedBefore: Boolean, val micMuted: Boolean)

/**
 * From [cover] (with [mutedBefore] saved while one is on) and the mic [micMuted] now to [next]:
 * on saves the mute and mutes, a switch keeps what was saved, off restores it. A mute or unmute
 * by hand while a cover is on replaces what was saved ([withMicMuted]).
 */
internal fun coverStep(cover: StreamCover, mutedBefore: Boolean, micMuted: Boolean, next: StreamCover): CoverStep = when {
    next == cover -> CoverStep(cover, mutedBefore, micMuted)
    cover == StreamCover.None -> CoverStep(next, mutedBefore = micMuted, micMuted = true)
    next == StreamCover.None -> CoverStep(next, mutedBefore = false, micMuted = mutedBefore)
    else -> CoverStep(next, mutedBefore, micMuted = true)
}

/** The mic muted or not by hand; during a cover that is also what stays after it. */
internal fun StreamState.withMicMuted(muted: Boolean): StreamState =
    copy(micMuted = muted, mutedBeforeCover = if (cover == StreamCover.None) mutedBeforeCover else muted)

/** A tap on [tapped]'s button: on, or off when it is the one on. */
internal fun coverAfterTap(cover: StreamCover, tapped: StreamCover): StreamCover = if (cover == tapped) StreamCover.None else tapped

/** [cover] into the stream (None: the camera again), with the mic per [coverStep]. Any phase. Main thread. */
fun StreamController.setStreamCover(cover: StreamCover) {
    val s = _state.value
    val step = coverStep(s.cover, s.mutedBeforeCover, s.micMuted, cover)
    if (step.cover == s.cover) return
    // The cover's own mute first: what is saved for after it is set below.
    setMicMuted(step.micMuted)
    _state.update { it.copy(cover = step.cover, mutedBeforeCover = step.mutedBefore) }
    privacyCoverChanged(step.cover)
    log("stream cover ${step.cover}")
}

/** What the mic does when the cover that is on goes off, from a workflow; nothing without a cover. Main thread. */
fun StreamController.setMutedAfterCover(muted: Boolean) = _state.update { if (it.cover == StreamCover.None) it else it.copy(mutedBeforeCover = muted) }

/** The link sheet's "Back to normal delay" (auto-grow, SWIRL-391): the start delay again. Main thread. */
fun StreamController.resetDelay() {
    stream?.uplink?.resetLatency() ?: return
    log("delay reset asked")
}

/** The rail's cover buttons: one tap on, a tap on the other switches, the same again off. Main thread. */
fun StreamController.toggleStreamCover(tapped: StreamCover) = setStreamCover(coverAfterTap(_state.value.cover, tapped))
