package com.streamwizard.irl.media.recording

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.VideoCodec
import java.io.ByteArrayOutputStream

/**
 * Decodes one keyframe ([KeyframeGrab]) into a JPEG (SWIRL-122 snapshots): a short-lived
 * MediaCodec decoder, no surface, YUV out, `YuvImage` to JPEG. The picture is what viewers get
 * (upright, the stream's size). Blocking (about 100 ms): call it on a worker thread.
 */
internal object KeyframeJpeg {
    private const val TIMEOUT_US = 2_000_000L

    /** Null when the decoder gave no usable picture in time. [width]/[height] only size the decoder. */
    fun encode(config: EncodedFrame, key: EncodedFrame, width: Int, height: Int, quality: Int = 90): ByteArray? {
        val mime = (config.codec as VideoCodec).mime
        val codec = MediaCodec.createDecoderByType(mime)
        try {
            val format = decoderFormat(mime, width, height, config.size + key.size)
            codec.configure(format, null, null, 0)
            codec.start()
            queue(codec, config, MediaCodec.BUFFER_FLAG_CODEC_CONFIG)
            queue(codec, key, MediaCodec.BUFFER_FLAG_KEY_FRAME)
            queue(codec, null, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            val info = MediaCodec.BufferInfo()
            val deadline = System.nanoTime() + TIMEOUT_US * 1_000
            while (System.nanoTime() < deadline) {
                val index = codec.dequeueOutputBuffer(info, 10_000)
                if (index < 0) continue // try again, format or buffers changed
                try {
                    if (info.size > 0) codec.getOutputImage(index)?.use { return jpegOf(it, quality) }
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return null
                } finally {
                    codec.releaseOutputBuffer(index, false)
                }
            }
            return null
        } finally {
            runCatching { codec.stop() }
            codec.release()
        }
    }

    /**
     * YUV out; input buffers of [inputBytes] at least: the default size follows [width]×[height]
     * and can be smaller than a high-bitrate keyframe, which then does not fit.
     */
    fun decoderFormat(mime: String, width: Int, height: Int, inputBytes: Int): MediaFormat =
        MediaFormat.createVideoFormat(mime, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, inputBytes)
        }

    private fun queue(codec: MediaCodec, frame: EncodedFrame?, flags: Int) {
        val index = codec.dequeueInputBuffer(TIMEOUT_US)
        check(index >= 0) { "decoder input not ready" }
        val buf = checkNotNull(codec.getInputBuffer(index))
        buf.clear()
        frame?.let { buf.put(it.data()) }
        codec.queueInputBuffer(index, 0, frame?.size ?: 0, frame?.captureTsUs ?: 0, flags)
    }

    private fun jpegOf(image: Image, quality: Int): ByteArray? {
        if (image.format != ImageFormat.YUV_420_888) return null
        val crop = image.cropRect
        val p = image.planes
        fun plane(i: Int) = YuvPlane(p[i].buffer, p[i].rowStride, p[i].pixelStride)
        val nv21 = nv21(plane(0), plane(1), plane(2), crop.width(), crop.height(), crop.left, crop.top)
        val w = crop.width() and -2
        val h = crop.height() and -2
        val out = ByteArrayOutputStream()
        if (!YuvImage(nv21, ImageFormat.NV21, w, h, null).compressToJpeg(Rect(0, 0, w, h), quality, out)) return null
        return out.toByteArray()
    }
}
