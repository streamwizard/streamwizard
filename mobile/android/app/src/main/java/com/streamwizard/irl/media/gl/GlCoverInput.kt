package com.streamwizard.irl.media.gl

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.opengl.GLES20
import android.os.Handler
import android.util.Log
import com.streamwizard.irl.media.camera.VideoSize

/**
 * The cover cards' look (SWIRL-379): ARGB colours and texts, given by the app (theme colours,
 * strings.xml). [background] must stay above [DARK_LEVEL] in a channel: a cover frame is never
 * checked for black, but a dark card would look like a dead stream.
 */
data class CoverCardStyle(
    val background: Int = 0xFF171717.toInt(),
    val titleColor: Int = 0xFFFAFAFA.toInt(),
    val subtitleColor: Int = 0xFFA1A1A1.toInt(),
    val titles: Map<StreamCover, String> = emptyMap(),
    val subtitle: String = "",
)

/**
 * The GL stage's cover (SWIRL-379), GL thread only: the card's background as a plain fill, the
 * card over it once latched. A card that fails to build or draw falls back to the fill, logged
 * once and not built again until the cover changes ([coverCardBuild]); never the stage's fault.
 */
internal class GlCoverSlot(private val handler: Handler) {
    private var card: GlCoverInput? = null
    private var failedFor: StreamCover? = null

    /** [cover] (not None) as the frame of [size]; leaves no GL error behind. */
    fun draw(cover: StreamCover, style: CoverCardStyle, quads: GlQuadDrawer, size: VideoSize) {
        fill(style.background)
        if (coverCardBuild(cover, card?.cover, failedFor)) {
            dropCard()
            card = runCatching { GlCoverInput(cover, size, style, handler) }.onFailure { fail(cover, it) }.getOrNull()
        }
        val c = card?.takeIf { it.cover == cover }
        if (c != null && coverDraw(cover, c.ready) == CoverDraw.CARD) {
            runCatching {
                c.draw(quads, size)
                val e = GLES20.glGetError()
                check(e == GLES20.GL_NO_ERROR) { "draw 0x${Integer.toHexString(e)}" }
            }.onFailure {
                fail(cover, it)
                // A half-drawn card must not leave what was under it.
                fill(style.background)
            }
        }
        drainGlErrors()
    }

    /** No cover: the card goes; the next cover builds one again. */
    fun off() {
        failedFor = null
        dropCard()
    }

    private fun dropCard() {
        card?.let { runCatching { it.release() } }
        card = null
    }

    private fun fail(cover: StreamCover, e: Throwable) {
        Log.w(TAG, "cover card failed; its background only", e)
        dropCard()
        failedFor = cover
        drainGlErrors()
    }

    private fun fill(argb: Int) {
        GLES20.glClearColor(Color.red(argb) / 255f, Color.green(argb) / 255f, Color.blue(argb) / 255f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
    }
}

/**
 * A [StreamCover] card on the GL stage: painted once with a software canvas into its own
 * [GlOverlayInput] at the stream frame's [size], so it is drawn by the stage's one program, upright
 * whatever the stream's turn. [ready] once its picture is latched. GL thread only.
 */
internal class GlCoverInput(val cover: StreamCover, size: VideoSize, style: CoverCardStyle, handler: Handler) {
    private val input = GlOverlayInput(size, FULL_QUAD, handler) { latch(it) }

    val ready: Boolean get() = input.ready

    init {
        runCatching {
            val canvas = input.surface.lockCanvas(null)
            try {
                paintCoverCard(canvas, style, cover)
            } finally {
                input.surface.unlockCanvasAndPost(canvas)
            }
        }.onFailure { Log.w(TAG, "cover card not painted; its background only", it) }
    }

    fun draw(quads: GlQuadDrawer, size: VideoSize) = input.draw(quads, size)

    fun release() {
        input.release()
        input.surface.release()
    }

    private fun latch(it: GlOverlayInput) {
        runCatching { it.latch() }.onFailure { e -> Log.w(TAG, "cover card not latched; its background only", e) }
        // A latch error must not fail the next main draw's check (and with it the stream).
        drainGlErrors()
    }

    private companion object {
        val FULL_QUAD = pipQuad(FULL_RECT)
    }
}

private const val TAG = "SwirlCover"

private fun drainGlErrors() = repeat(8) { if (GLES20.glGetError() == GLES20.GL_NO_ERROR) return }

/** The card: [style]'s background, [cover]'s title in the middle, the subtitle (the app's name) below. */
internal fun paintCoverCard(canvas: Canvas, style: CoverCardStyle, cover: StreamCover) {
    canvas.drawColor(style.background)
    val short = minOf(canvas.width, canvas.height).toFloat()
    val x = canvas.width / 2f
    val y = canvas.height / 2f
    val title = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = style.titleColor
        textSize = short * 0.09f
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
    }
    canvas.drawText(style.titles[cover].orEmpty(), x, y, title)
    val subtitle = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = style.subtitleColor
        textSize = short * 0.045f
        textAlign = Paint.Align.CENTER
    }
    canvas.drawText(style.subtitle, x, y + short * 0.1f, subtitle)
}
