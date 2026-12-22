package com.streamwizard.irl.media

import com.streamwizard.irl.media.camera.VideoSize

/**
 * Any thread (SWIRL-358): the web overlays' input of [size] pixels into the stream, or none (null), with
 * its surfaces going to [target]. Applied on the switch thread under the lock (never blocks the
 * caller); a run that is not going applies it at its next start.
 */
internal fun CameraEncodePipeline.setStreamOverlay(size: VideoSize?, target: StreamOverlayTarget) {
    video.overlay.target = target
    // A closed pipeline's thread rejects it: nothing left to apply then.
    runCatching {
        switchThread.execute {
            synchronized(lock) {
                // A dropped input (GL fault) comes back when the overlay is switched on again or changed.
                if (video.overlay.wanted == size && !video.overlay.dropped) return@synchronized
                video.overlay.changed(size)
                // SWIRL-373: a run in GL bypass restarts its video half with the stage, which takes the overlay.
                if (running && !restartIfStageNeeded()) video.applyOverlay()
            }
        }
    }
}

/** Any thread (SWIRL-358): why an overlay's page is not in the stream (never its URL); the web side tells each overlay once per run. */
internal fun CameraEncodePipeline.tellStreamOverlay(message: String) = video.overlay.tellPage(message)
