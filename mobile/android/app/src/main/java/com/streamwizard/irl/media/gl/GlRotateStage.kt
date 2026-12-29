package com.streamwizard.irl.media.gl

import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The GL stage between camera and encoder (SWIRL-113, architecture §3.3): the camera renders into
 * [inputSurface] (a SurfaceTexture), each frame is drawn as one quad onto the encoder's input
 * surface, turned for [displayRotation] ([streamRotationDegrees] with the camera's
 * [sensorOrientation] and [frontFacing], fixed per input). A switch to another camera gets a new
 * input on the same stage and encoder ([newInput], SWIRL-293): the encoder only ever sees the
 * stage's own buffers, never a camera's.
 * [displayRotation] is settable from any thread and used from the next frame, no encoder restart;
 * a frame drawn with another turn than the last one calls [onRotationChange] (keyframe). Each frame keeps its camera timestamp
 * (`eglPresentationTimeANDROID`), so the encoder's pts and the capture clock mapping stay as
 * without the stage. The first frames of each input that are black ([isDarkFrame], at most
 * [DARK_SKIP_MAX]) are dropped: a camera's first frames can be black. That includes the stage's
 * first input, so at stream start and at every video restart too (up to 10 frames, about 0.33 s
 * at 30 fps, before the encoder gets its first picture).
 *
 * Picture-in-picture (SWIRL-347): a second camera can feed [addPipInput]. Only the main input's
 * frames are drawn and timed; each draws the small input's newest frame too, big or in a corner
 * per [pipLayout] ([pipDraw]). Swap, place and look never touch a camera.
 *
 * Web overlay (SWIRL-358): a page software-drawn into [addOverlayInput]'s surface is blended over
 * each frame, stream and preview alike, over the whole frame (the pages place themselves, SWIRL-65); never over a frame
 * still checked for black. Its frames only replace the picture, they never trigger a draw. Its
 * faults drop the overlay alone ([onOverlayError]), never the stage.
 *
 * Cover (SWIRL-379): while [coverSource] gives one, each stream frame is its card ([GlCoverSlot]) instead
 * of the camera, PiP and the page, still timed by the camera; never checked for black. The preview
 * keeps the camera.
 *
 * Preview only (SWIRL-403, [encoderSurface] null): a GL-bypassed run's second camera output, drawn
 * only to the preview ([setPreview]) on a 1x1 pbuffer context, as if [encoderPaused] for good.
 *
 * The constructor blocks until EGL is up and throws if it is not. [onError]: a GL failure while
 * running (reported once; the stage then drains and drops frames). Release order: stop the camera first,
 * then [release], then the encoder.
 */
class GlRotateStage(
    encoderSurface: Surface?,
    size: VideoSize,
    // GL thread only after the constructor ([newInput] changes them).
    private var sensorOrientation: Int,
    private var frontFacing: Boolean,
    private val onRotationChange: () -> Unit,
    private val onError: (String) -> Unit,
) {
    @Volatile var displayRotation: Int = Surface.ROTATION_90

    /** SWIRL-373: frames go only to the preview, not the encoder (nothing sent); any thread, from the next frame. */
    @Volatile var encoderPaused = false

    /** No encoder output: frames go only to the preview (SWIRL-403). */
    private val previewOnly = encoderSurface == null

    /** Picture-in-picture (SWIRL-347): settable from any thread, used from the next frame. */
    @Volatile var pipLayout = PipLayout()

    /** The mirror setting for the front picture of the mixed preview (never the stream); read each frame. */
    @Volatile var mirrorFrontPreview: () -> Boolean = { true }

    /** The small input failed in GL and was dropped (GL thread): its camera must stop too. */
    @Volatile var onPipError: ((String) -> Unit)? = null

    /**
     * The preview output was dropped (GL thread); SWIRL-403: never back to the camera, a restart's
     * new stage takes it. stageFailed: the whole stage failed, the preview's surface itself is fine.
     */
    @Volatile var onPreviewError: ((stageFailed: Boolean) -> Unit)? = null

    /** What viewers see instead of the camera (SWIRL-379): read at every frame, never copied. Set before the first frame. */
    @Volatile var coverSource: () -> StreamCover = { StreamCover.None }

    /** The seconds before a photo, drawn into the stream only (the live view shows its own); 0: none, [VIEWER_FLASH]: its flash. Read at every frame. */
    @Volatile var countdownSource: () -> Int = { 0 }

    /** SWIRL-65: false while the layout canvas draws every overlay itself: the preview leaves the page out, the stream keeps it. */
    @Volatile var overlayInPreview: () -> Boolean = { true }

    /** The cover cards' look; set before the first cover. */
    @Volatile var coverCard = CoverCardStyle()

    /** The web overlay's input failed in GL and was dropped (GL thread); the stream goes on without it. */
    @Volatile var onOverlayError: ((String) -> Unit)? = null

    private val thread = HandlerThread("swirl-gl").apply { start() }
    private val handler = Handler(thread.looper)

    // GL thread only.
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var context: EGLContext = EGL14.EGL_NO_CONTEXT
    private var window: EGLSurface = EGL14.EGL_NO_SURFACE
    internal lateinit var quads: GlQuadDrawer
    private var config: EGLConfig? = null
    private var texture = 0
    internal var failed = false
    internal var released = false
    internal var viewport = size
    private var lastDegrees: Int? = null
    private val stMatrix = FloatArray(16)

    /** Frames of the current input still checked for black, and those dropped so far. */
    private var darkChecksLeft = 0
    private var darkDropped = 0
    internal var darkRow: ByteBuffer? = null
    private val tsLog = GlStageTimestampLog()

    private lateinit var texture2d: SurfaceTexture

    /** The small camera's input and the mixed preview (SWIRL-347); GL thread only. */
    internal var pip: GlPipInput? = null
    private var preview: GlPreviewOutput? = null

    /** A small input no longer drawn after a GL failure, kept until its camera has stopped ([removePipInput]). */
    internal var droppedPip: GlPipInput? = null

    /** The web overlay's input (SWIRL-358); GL thread only. */
    internal var overlay: GlOverlayInput? = null

    /** The cover's card (SWIRL-379); GL thread only. */
    private val coverSlot = GlCoverSlot(handler)
    private val countdownSlot = GlCountdownSlot(handler)

    /** Photos of the cameras alone. */
    internal val photos = GlPhotoSlot()

    /** Where the camera renders; a new one after each [newInput]. */
    @Volatile
    var inputSurface: Surface
        private set

    init {
        var error: Throwable? = null
        var surface: Surface? = null
        val done = CountDownLatch(1)
        // Whoever claims first wins: the set-up (hands over) or the timeout (the set-up tears down).
        val claimed = AtomicBoolean(false)
        handler.post {
            try {
                setUp(encoderSurface, size)
                surface = Surface(texture2d)
                if (!claimed.compareAndSet(false, true)) {
                    surface.release()
                    tearDown()
                }
            } catch (e: Throwable) {
                error = e
                tearDown()
            }
            done.countDown()
        }
        if (!done.await(INIT_TIMEOUT_S, TimeUnit.SECONDS)) {
            if (claimed.compareAndSet(false, true)) error = GlStageTimeout() else done.await()
        }
        error?.let {
            thread.quitSafely()
            if (it is GlStageTimeout) throw it
            throw IllegalStateException("GL stage: ${it.message}", it)
        }
        inputSurface = surface!!
    }

    private fun setUp(encoderSurface: Surface?, size: VideoSize) {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        val version = IntArray(2)
        check(EGL14.eglInitialize(display, version, 0, version, 1)) { "eglInitialize" }
        val attribs = intArrayOf(
            EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        ) + (
            // Preview only: no encoder to record for, and a pbuffer for the context.
            if (encoderSurface != null) intArrayOf(EGL_RECORDABLE_ANDROID, 1) else intArrayOf(EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT)
            ) + EGL14.EGL_NONE
        val configs = arrayOfNulls<EGLConfig>(1)
        val count = IntArray(1)
        check(EGL14.eglChooseConfig(display, attribs, 0, configs, 0, 1, count, 0) && count[0] > 0) { if (encoderSurface != null) "no recordable EGL config" else "no window+pbuffer EGL config" }
        val config = configs[0]!!.also { this.config = it }
        context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
        check(context != EGL14.EGL_NO_CONTEXT) { "eglCreateContext 0x${Integer.toHexString(EGL14.eglGetError())}" }
        window = if (encoderSurface != null) {
            EGL14.eglCreateWindowSurface(display, config, encoderSurface, intArrayOf(EGL14.EGL_NONE), 0)
        } else {
            EGL14.eglCreatePbufferSurface(display, config, intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0)
        }
        check(window != EGL14.EGL_NO_SURFACE) { "eglCreate*Surface 0x${Integer.toHexString(EGL14.eglGetError())}" }
        check(EGL14.eglMakeCurrent(display, window, window, context)) { "eglMakeCurrent" }
        val w = IntArray(1)
        val h = IntArray(1)
        EGL14.eglQuerySurface(display, window, EGL14.EGL_WIDTH, w, 0)
        EGL14.eglQuerySurface(display, window, EGL14.EGL_HEIGHT, h, 0)
        if (w[0] > 0 && h[0] > 0 && !previewOnly) viewport = VideoSize(w[0], h[0])

        quads = GlQuadDrawer()
        newTexture(size)
    }

    /** GL thread: the camera's texture and its SurfaceTexture for a new input. */
    private fun newTexture(size: VideoSize) {
        texture = newOesTexture()
        val st = SurfaceTexture(texture)
        st.setDefaultBufferSize(size.width, size.height)
        // A callback of a replaced input, still queued, must not draw the new one's empty texture.
        st.setOnFrameAvailableListener({ if (it === texture2d) drawFrame() }, handler)
        texture2d = st
        darkChecksLeft = DARK_SKIP_MAX
        darkDropped = 0
        tsLog.reset()
    }

    /**
     * A new camera into the running stage and encoder (SWIRL-293): a new SurfaceTexture and
     * [inputSurface] at [size], turned for that camera's [sensorOrientation] and [frontFacing].
     * The old input is released with any of its frames still queued: stop its camera first.
     * Blocks until done; throws when the stage has failed or is released, or after 2 s.
     */
    fun newInput(size: VideoSize, sensorOrientation: Int, frontFacing: Boolean): Surface = onGlThread("new input") {
        check(!released && !failed) { "stage not running" }
        texture2d.setOnFrameAvailableListener(null)
        inputSurface.release()
        texture2d.release()
        GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
        this.sensorOrientation = sensorOrientation
        this.frontFacing = frontFacing
        lastDegrees = null
        newTexture(size)
        Surface(texture2d).also { inputSurface = it }
    }

    private fun drawFrame() {
        if (released) return
        if (failed) {
            // Keeps the camera's queue moving: a stalled output would stall the camera's other one (the encoder's, SWIRL-403).
            runCatching { texture2d.updateTexImage() }
            return
        }
        try {
            texture2d.updateTexImage()
            texture2d.getTransformMatrix(stMatrix)
            val degrees = streamRotationDegrees(displayRotation, sensorOrientation, frontFacing)
            val turned = rotationChanged(lastDegrees, degrees)
            lastDegrees = degrees
            val matrix = streamTextureMatrix(stMatrix, degrees)
            val layout = pipLayout
            var small = pip
            if (small != null && pipInputStale(small.ready, System.nanoTime() - small.lastFrameNs, small.mainFramesSince++)) {
                dropPip(small, "no frames")
                small = null
            }
            val paused = encoderPaused || previewOnly
            val draw = pipDraw(layout, small?.ready == true, darkChecksLeft > 0 && !paused)
            if (paused) {
                // The black check waits for the encoder's first frame; the preview shows what the camera gives.
                drawPreview(matrix, layout, draw, small, overlay?.takeIf { it.ready })
                tsLog.dropped(texture2d.timestamp, dark = false)
                return
            }
            val shown = coverSource()
            if (shown != StreamCover.None) {
                // The camera is warm by the time the cover goes: its frames need no black check then.
                darkChecksLeft = 0
                coverSlot.draw(shown, coverCard, quads, viewport)
            } else {
                coverSlot.off()
                compose(matrix, layout, draw, small, viewport, mirrorSmall = false, mirrorMain = false)
            }
            val glError = GLES20.glGetError()
            check(glError == GLES20.GL_NO_ERROR) { "draw 0x${Integer.toHexString(glError)}" }
            if (darkChecksLeft > 0) {
                darkChecksLeft--
                // The check must never fail the stage: a failed read counts as a picture.
                if (runCatching { drawnFrameIsDark() }.getOrDefault(false)) {
                    darkDropped++
                    tsLog.dropped(texture2d.timestamp, dark = true)
                    return // not swapped: the encoder never gets it, the next draw covers it
                }
                darkChecksLeft = 0
                if (darkDropped > 0) Log.i(TAG, "first picture of the camera after $darkDropped black frames (dropped)")
            }
            if (shown == StreamCover.None) photos.read(viewport)
            // After the black check, which must never read the page; so the first camera picture has it already.
            val page = overlay?.takeIf { it.ready }
            if (shown == StreamCover.None) page?.let { drawOverlay(it, viewport) }
            countdownSlot.draw(if (shown == StreamCover.None) countdownSource() else 0, quads, viewport)
            EGLExt.eglPresentationTimeANDROID(display, window, texture2d.timestamp)
            check(EGL14.eglSwapBuffers(display, window)) { "eglSwapBuffers 0x${Integer.toHexString(EGL14.eglGetError())}" }
            PipePowerCounters.add(PipeCount.GL_FRAMES)
            tsLog.toEncoder(texture2d.timestamp)
            drawPreview(matrix, layout, draw, small, page)
            // After the swap, so the keyframe most likely lands on the first turned frame.
            if (turned) onRotationChange()
        } catch (e: Exception) {
            failed = true
            Log.e(TAG, "GL stage failed", e)
            // A preview this stage draws would freeze from now on: let it go, as a preview failure does.
            preview?.let { out ->
                runCatching { out.release() }
                preview = null
                // The stage failed, not the preview's surface: that one is still good for the next stage.
                onPreviewError?.invoke(true)
            }
            onError("GL stage: ${e.message}")
        }
    }

    /**
     * GL thread: one output's picture, the main input's frame with the small input's newest
     * per [draw] and [layout]. The small (front) picture is centre-cropped to its place, and
     * mirrored when [mirrorSmall] (the preview's mirror setting); the main one when [mirrorMain]
     * (a front main camera in the preview, SWIRL-358).
     */
    private fun compose(mainMatrix: FloatArray, layout: PipLayout, draw: PipDraw, small: GlPipInput?, size: VideoSize, mirrorSmall: Boolean, mirrorMain: Boolean) {
        val fullMain = if (mirrorMain) FULL_QUAD_MIRRORED else FULL_QUAD
        if (small == null || !draw.small) {
            quads.draw(texture, mainMatrix, fullMain, size)
            return
        }
        val degrees = pipDegrees(small)
        val smallMatrix = streamTextureMatrix(small.matrix, degrees)
        val frame = size.width.toFloat() / size.height
        // SWIRL-514: the small spot shows the frame's shape or a square, each camera centre-cropped to it.
        val spot = if (layout.look.shape.square) 1f else frame
        if (draw.bigIsMain) {
            quads.draw(texture, mainMatrix, fullMain, size)
            val g = pipGeometry(layout.look, size.width, size.height, pipCrop(small.size.width, small.size.height, degrees, spot), mirrorSmall)
            quads.draw(small.texture, smallMatrix, g.quad, size, g.mask)
        } else {
            quads.draw(small.texture, smallMatrix, pipQuad(FULL_RECT, pipCrop(small.size.width, small.size.height, degrees, frame), mirrorSmall), size)
            val g = pipGeometry(layout.look, size.width, size.height, pipCrop(size.width, size.height, 0, spot), mirrorMain)
            quads.draw(texture, mainMatrix, g.quad, size, g.mask)
        }
    }

    internal fun pipDegrees(input: GlPipInput) = streamRotationDegrees(displayRotation, input.sensorOrientation, input.frontFacing)

    /** GL thread, after the stream frame's swap: the same picture into the preview. A preview failure drops the preview, never the stage. */
    private fun drawPreview(mainMatrix: FloatArray, layout: PipLayout, draw: PipDraw, small: GlPipInput?, streamPage: GlOverlayInput?) {
        val out = preview ?: return
        val page = streamPage?.takeIf { overlayInPreview() }
        try {
            check(EGL14.eglMakeCurrent(display, out.egl, out.egl, context)) { "preview eglMakeCurrent" }
            val size = out.size()
            if (size.width > 0 && size.height > 0) {
                val mirror = mirrorFrontPreview()
                // As the camera's own preview: a front main camera mirrored per the setting; the page never.
                compose(mainMatrix, layout, draw, small, size, mirrorSmall = mirror, mirrorMain = frontFacing && mirror)
                if (page != null) {
                    // A preview draw error is not the page's: only its own may drop it.
                    clearGlErrors()
                    drawOverlay(page, size)
                }
                check(EGL14.eglSwapBuffers(display, out.egl)) { "preview eglSwapBuffers 0x${Integer.toHexString(EGL14.eglGetError())}" }
            }
        } catch (e: Exception) {
            Log.w(TAG, "preview output failed; the stream goes on", e)
            out.release()
            preview = null
            onPreviewError?.invoke(false)
        } finally {
            clearGlErrors()
            EGL14.eglMakeCurrent(display, window, window, context)
        }
    }

    /**
     * The live preview from the stage (SWIRL-347: the mixed PiP picture), or none ([surface] null).
     * The surface must have no other producer (stop or detach its camera first). Blocks; false
     * when the stage cannot take it (then no preview shows until a restart, SWIRL-403).
     */
    fun setPreview(surface: Surface?): Boolean = runCatching {
        onGlThread("preview") {
            preview?.release()
            preview = null
            if (surface != null) {
                check(!released && !failed) { "stage not running" }
                val out = GlPreviewOutput(display, config!!, surface)
                try {
                    check(EGL14.eglMakeCurrent(display, out.egl, out.egl, context)) { "preview eglMakeCurrent" }
                    EGL14.eglSwapInterval(display, 0)
                } catch (e: Exception) {
                    out.release()
                    throw e
                } finally {
                    EGL14.eglMakeCurrent(display, window, window, context)
                }
                preview = out
            }
        }
    }.onFailure { Log.w(TAG, "preview not taken (${it.message})") }.isSuccess

    internal fun clearGlErrors() = repeat(MAX_GL_ERRORS) { if (GLES20.glGetError() == GLES20.GL_NO_ERROR) return }

    /**
     * The small camera's input (SWIRL-347) at [size], turned for its [sensorOrientation] and
     * [frontFacing]; replaces one there was (stop that camera first). Drawn from its first
     * non-black frame on, the main input's frames keep the timing. Blocks; throws when the
     * stage has failed or is released, or after 2 s.
     */
    fun addPipInput(size: VideoSize, sensorOrientation: Int, frontFacing: Boolean): Surface = onGlThread("PiP input") {
        check(!released && !failed) { "stage not running" }
        releasePip()
        GlPipInput(size, sensorOrientation, frontFacing, handler) { onPipFrame(it) }.also { pip = it }.surface
    }

    /** Removes the small camera's input (stop that camera first); the next frame is the main input alone. */
    fun removePipInput() {
        runCatching {
            onGlThread("PiP removal") { releasePip() }
        }.onFailure { Log.w(TAG, "${it.message}") }
    }

    /**
     * The web overlays' input (SWIRL-358): a surface of the stream frame's aspect, at most [cap]'s
     * pixel count ([overlayInputSize]), drawn over the whole frame; the pages place themselves in
     * it (SWIRL-65). Replaces one there was. Blocks; throws when the stage has failed or is
     * released, or after 2 s.
     */
    fun addOverlayInput(cap: VideoSize): Surface = onGlThread("overlay input", abandonLate = true) {
        check(!released && !failed) { "stage not running" }
        releaseOverlay()
        // The preview uses the same quad, so it shows what viewers get.
        GlOverlayInput(overlayInputSize(viewport, cap), pipQuad(FULL_RECT), handler) { onOverlayFrame(it) }.also { overlay = it }.surface
    }

    /** Removes the web overlay's input; the next frame is drawn without it. */
    fun removeOverlayInput() {
        runCatching {
            onGlThread("overlay removal") { releaseOverlay() }
        }.onFailure { Log.w(TAG, "${it.message}") }
    }

    /**
     * Runs [block] on the GL thread and waits up to 2 s. [abandonLate]: whoever claims first wins,
     * the block (it runs, the caller waits for it) or the caller's timeout (the block is skipped,
     * so a late add leaves nothing behind nobody owns).
     */
    private fun <T> onGlThread(what: String, abandonLate: Boolean = false, block: () -> T): T {
        var result: Result<T>? = null
        val done = CountDownLatch(1)
        val claimed = AtomicBoolean(false)
        val posted = handler.post {
            if (!abandonLate || claimed.compareAndSet(false, true)) result = runCatching(block)
            done.countDown()
        }
        if (!(posted && done.await(INIT_TIMEOUT_S, TimeUnit.SECONDS))) {
            // Started already (claimed by the block): it finishes soon.
            check(posted && abandonLate && !claimed.compareAndSet(false, true)) { "GL stage: $what did not finish in time" }
            done.await()
        }
        return result!!.getOrElse { throw IllegalStateException("GL stage: ${it.message}", it) }
    }

    /** Releases the SurfaceTexture, its Surface and EGL. Blocks up to 2 s; idempotent. */
    fun release() {
        val done = CountDownLatch(1)
        val posted = handler.post {
            if (!released) {
                released = true
                inputSurface.release()
                tearDown()
            }
            done.countDown()
        }
        if (!posted) return
        if (!done.await(INIT_TIMEOUT_S, TimeUnit.SECONDS)) Log.w(TAG, "GL stage release timed out")
        thread.quitSafely()
    }

    private fun tearDown() {
        releasePip()
        releaseOverlay()
        coverSlot.off()
        countdownSlot.off()
        preview?.release()
        preview = null
        if (::texture2d.isInitialized) {
            texture2d.setOnFrameAvailableListener(null)
            texture2d.release()
        }
        if (display != EGL14.EGL_NO_DISPLAY) {
            if (::quads.isInitialized) quads.release()
            if (texture != 0) GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            if (window != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, window)
            if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
            // No eglTerminate: the default display is shared with the rest of the process (HWUI).
            EGL14.eglReleaseThread()
        }
        window = EGL14.EGL_NO_SURFACE
        context = EGL14.EGL_NO_CONTEXT
        display = EGL14.EGL_NO_DISPLAY
    }

    internal companion object {
        const val TAG = "SwirlGl"
        const val EGL_RECORDABLE_ANDROID = 0x3142
        const val INIT_TIMEOUT_S = 2L

        const val MAX_GL_ERRORS = 8
        val FULL_QUAD = pipQuad(FULL_RECT)
        val FULL_QUAD_MIRRORED = pipQuad(FULL_RECT, mirror = true)
    }
}

/**
 * The GL set-up did not finish in time. It may still hold the encoder's surface as an EGL window,
 * so the camera must not fall back to that surface: the encoder start fails instead.
 */
class GlStageTimeout : IllegalStateException("GL stage did not start in time")
