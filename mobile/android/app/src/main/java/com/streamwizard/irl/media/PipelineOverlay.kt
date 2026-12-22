package com.streamwizard.irl.media

import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.GlRotateStage

/**
 * The web side of the stream overlay (SWIRL-358). Called on the pipeline's threads: must not
 * block (post to the main thread).
 */
internal interface StreamOverlayTarget {
    /**
     * The current GL stage's overlay input, or null while there is none (also during a video
     * restart: keep the page). Each surface handed over is the target's: it releases it once
     * replaced or stopped; the stage releases only its texture side.
     */
    fun onSurface(surface: Surface?)

    /** The pipeline stopped: no stage until its next start. */
    fun onStopped()
}

/**
 * The stream overlay's input on the GL stage of a [PipelineVideo] run (SWIRL-358): the page size
 * [wanted], added to each new stage ([attach]) and handed to [target], taken off before a stage
 * is released ([detach]). Under the pipeline's lock.
 */
internal class PipelineOverlay(private val setError: (String?) -> Unit) {
    /** The overlay input's pixel cap ([com.streamwizard.irl.media.gl.overlayInputSize]), or null: no overlay in the stream. */
    var wanted: VideoSize? = null

    @Volatile var target: StreamOverlayTarget? = null

    /** The stage that holds the input. */
    private var stage: GlRotateStage? = null

    /** The streamer heard why the overlay is out of the stream: once per pipeline run and overlay ([tell]). */
    @Volatile private var told = false

    /** The stage dropped the input after a GL fault (GL thread): the same [wanted] attaches again. */
    @Volatile var dropped = false
        private set

    /**
     * [newStage] is the run's stage (null: the GL stage did not start): the input on it when
     * [wanted]. [quiet]: a message about the stage was just shown; this one must not replace it.
     */
    fun attach(newStage: GlRotateStage?, quiet: Boolean = false) {
        detach()
        dropped = false
        val size = wanted ?: return
        if (newStage == null) {
            Log.w(TAG, "stream overlay off: the GL stage is not running")
            if (!quiet) tell("Overlay not in the stream: the video stage did not start")
            return
        }
        val surface = try {
            newStage.addOverlayInput(size)
        } catch (e: Exception) {
            Log.w(TAG, "stream overlay off: ${e.message}")
            return
        }
        // GL thread: the stage already dropped it (and logged why); the page stops drawing, the stream goes on.
        // shortcut: after a drop the page stays loaded (not drawn); a video restart, a switch off/on or a changed overlay attaches it again (a fault that persists is told once per run); tear the page down here if that costs heat on the S24
        newStage.onOverlayError = { message ->
            dropped = true
            target?.onSurface(null)
            // The GL message only: no URL in it.
            tell("Overlay left the stream: $message")
        }
        stage = newStage
        val t = target
        if (t != null) t.onSurface(surface) else surface.release()
    }

    /** Any thread: [message] (never a URL) to the streamer through the pipeline's error, once per run and overlay. */
    fun tell(message: String) {
        if (told) return
        told = true
        setError(message)
    }

    /** A page's own trouble (SWIRL-464): the web side already tells each overlay once per run, so no latch here. */
    fun tellPage(message: String) = setError(message)

    /** Under the lock: another overlay (or none) is wanted; its faults are told again. */
    fun changed(size: VideoSize?) {
        wanted = size
        told = false
    }

    /** The pipeline stopped: the web side drops the page; the next run tells again. */
    fun stopped() {
        told = false
        target?.onStopped()
    }

    /** Before the stage is released, or when no longer wanted: the web side lets go first. */
    fun detach() {
        val s = stage ?: return
        stage = null
        target?.onSurface(null)
        s.removeOverlayInput()
    }

    private companion object {
        const val TAG = "SwirlOverlay"
    }
}
