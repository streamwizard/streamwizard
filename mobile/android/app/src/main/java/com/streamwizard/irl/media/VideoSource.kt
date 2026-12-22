package com.streamwizard.irl.media

import android.view.Surface

/**
 * A source of raw video (architecture §3.3): the phone camera now, a USB UVC camera later.
 *
 * It renders into surfaces, zero copy: the encoder's input surface for the whole run, and a
 * preview that can come and go while the encoder keeps running (screen off, app in the
 * background, SWIRL-98). The GL stage ([com.streamwizard.irl.media.gl.GlRotateStage], SWIRL-113)
 * sits between the source and the encoder by handing the source its own surface instead of the
 * encoder's; later stages (privacy black frames, overlays) go there too.
 */
interface VideoSource {
    /**
     * Starts producing frames into [encoder] and, when given, [preview]; at least one of them.
     * Errors are reported asynchronously by the source.
     */
    fun start(encoder: Surface?, preview: Surface?)

    /** Adds the preview (or replaces the current one) while running. Returns at once. */
    fun attachPreview(surface: Surface)

    /**
     * Removes the preview. Blocks until the source no longer writes to it (a SurfaceView's
     * `surfaceDestroyed` or a TextureView's `onSurfaceTextureDestroyed` must not return before
     * that); the encoder keeps running.
     */
    fun detachPreview()

    /** Stops producing and releases the device. Returns once the targets are no longer used. */
    fun stop()
}

/**
 * A source that delivers already encoded video (network passthrough, §3.3): it skips the
 * encoder and pushes [EncodedFrame]s straight to the same sinks the encoder feeds.
 */
interface EncodedVideoSource {
    fun start(sink: EncodedFrameSink)

    fun stop()
}
