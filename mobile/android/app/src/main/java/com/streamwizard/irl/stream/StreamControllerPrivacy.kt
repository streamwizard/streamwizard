package com.streamwizard.irl.stream

import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.ProtocolUplink

// Privacy of [StreamController] beyond the cover itself (SWIRL-441): it survives a restart
// ([PrivacyStore]) and reaches the ingest over the stream's own links ([PrivacyBackup]).

/**
 * The state at process start: privacy still on from before a restart covers and mutes before
 * anything can run. The mic switch is the pipeline's, so it is set here too; the mute from
 * before the cover is not kept: privacy off unmutes.
 */
internal fun StreamState.withSavedPrivacy(on: Boolean, pipeline: StreamingPipeline): StreamState {
    if (!on) return this
    pipeline.setMicMuted(true)
    return copy(cover = StreamCover.Privacy, micMuted = true, mutedBeforeCover = false)
}

/**
 * The privacy scene over the stream's links (SWIRL-441), the backup of PrivacyScene's socket:
 * the ingest holds Cloud OBS on it while that socket is down. A change is sent at once whatever
 * the socket does (the phone may be offline a moment later); the sender repeats it for 30 s. A
 * new uplink gets the scene right after its start while privacy is on, else nothing. [scene]:
 * the privacy scene setting now. Main thread.
 */
internal class PrivacyBackup(private val scene: () -> String?) {
    /** What the ingest was last told (or would have been, with no uplink then): the scene, or null. */
    private var sent: String? = null

    private fun wanted(cover: StreamCover) = if (cover == StreamCover.Privacy) scene() else null

    /** The cover or the scene setting changed: a change goes to [uplink] (null: none runs). */
    fun changed(cover: StreamCover, uplink: ProtocolUplink?) {
        val w = wanted(cover)
        if (w == sent) return
        sent = w
        uplink?.setPrivacy(w)
    }

    /** [uplink] has just started. */
    fun started(cover: StreamCover, uplink: ProtocolUplink) {
        sent = wanted(cover) ?: return
        uplink.setPrivacy(sent)
    }
}

/** The privacy scene setting changed (AppContainer follows PrivacyScenePrefs). Main thread. */
fun StreamController.privacySceneChanged() = privacyBackup.changed(_state.value.cover, stream?.uplink)

/** After setStreamCover: saved for a restart, and to the ingest. */
internal fun StreamController.privacyCoverChanged(cover: StreamCover) {
    val on = cover == StreamCover.Privacy
    if (privacyStore.on != on) privacyStore.on = on
    privacyBackup.changed(cover, stream?.uplink)
}

/** A new uplink of a start or a session switch has just started. Main thread. */
internal fun StreamController.privacyUplinkStarted(uplink: ProtocolUplink) = privacyBackup.started(_state.value.cover, uplink)
