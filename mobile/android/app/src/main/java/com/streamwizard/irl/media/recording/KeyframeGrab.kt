package com.streamwizard.irl.media.recording

import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Takes the next keyframe the encoder sends (SWIRL-122 snapshots): the video `CONFIG` and the
 * `KEY` picture after it, so a decoder can turn it into a still. No keyframe is asked for: one
 * comes about every 2 s. [onKeyframe] runs once, on the encoder thread (it must only hand off);
 * after that, or after [cancel], every frame is ignored.
 */
class KeyframeGrab(private val onKeyframe: (config: EncodedFrame, key: EncodedFrame) -> Unit) : EncodedFrameSink {
    private var config: EncodedFrame? = null
    private val done = AtomicBoolean()

    /** False when it already took its keyframe (or was cancelled before). */
    fun cancel(): Boolean = done.compareAndSet(false, true)

    override fun onFrame(frame: EncodedFrame) {
        if (done.get()) return
        when (frame.type) {
            FrameType.CONFIG -> config = frame
            FrameType.KEY -> {
                val c = config ?: return
                if (done.compareAndSet(false, true)) onKeyframe(c, frame)
            }
            else -> Unit
        }
    }
}

/** One plane of a YUV_420_888 picture, with the numbers `android.media.Image.Plane` gives. */
class YuvPlane(val buffer: ByteBuffer, val rowStride: Int, val pixelStride: Int)

/**
 * The [width]×[height] window at ([left], [top]) of a YUV_420_888 picture as NV21 (Y rows, then
 * V/U interleaved at half resolution), what `android.graphics.YuvImage` compresses to JPEG. Odd
 * sizes and offsets are rounded down to even (4:2:0 chroma covers 2×2 pixels).
 */
fun nv21(y: YuvPlane, u: YuvPlane, v: YuvPlane, width: Int, height: Int, left: Int = 0, top: Int = 0): ByteArray {
    val w = width and -2
    val h = height and -2
    val x0 = left and -2
    val y0 = top and -2
    val out = ByteArray(w * h * 3 / 2)
    var o = 0
    for (row in 0 until h) {
        val base = (y0 + row) * y.rowStride + x0 * y.pixelStride
        for (col in 0 until w) out[o++] = y.buffer.get(base + col * y.pixelStride)
    }
    for (row in 0 until h / 2) {
        val vBase = (y0 / 2 + row) * v.rowStride + x0 / 2 * v.pixelStride
        val uBase = (y0 / 2 + row) * u.rowStride + x0 / 2 * u.pixelStride
        for (col in 0 until w / 2) {
            out[o++] = v.buffer.get(vBase + col * v.pixelStride)
            out[o++] = u.buffer.get(uBase + col * u.pixelStride)
        }
    }
    return out
}
