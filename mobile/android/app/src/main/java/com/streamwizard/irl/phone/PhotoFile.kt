package com.streamwizard.irl.phone

import android.graphics.Bitmap
import android.os.Build
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

/** [width]×[height] with its short side at most [shortSide], never larger than it was. */
internal fun fitted(width: Int, height: Int, shortSide: Int): Pair<Int, Int> {
    val scale = minOf(1f, shortSide.toFloat() / minOf(width, height))
    return (width * scale).roundToInt() to (height * scale).roundToInt()
}

/** The first of [QUALITIES] that fits in [maxBytes], or the last: a busy picture takes a lot more room than a calm one. */
internal fun smallEnough(maxBytes: Int, encode: (quality: Int) -> ByteArray): ByteArray {
    lateinit var bytes: ByteArray
    for (quality in QUALITIES) {
        bytes = encode(quality)
        if (bytes.size <= maxBytes) break
    }
    return bytes
}

private val QUALITIES = listOf(80, 65, 50, 35)

/** This photo as a WebP for the streamer's media. Slow: a worker thread. */
fun Bitmap.toWebp(size: PhotoSize): ByteArray {
    val (w, h) = fitted(width, height, size.shortSide)
    val scaled = if (w == width && h == height) this else Bitmap.createScaledBitmap(this, w, h, true)
    try {
        return smallEnough(size.maxBytes) { quality -> scaled.encoded(webp, quality) }
    } finally {
        if (scaled !== this) scaled.recycle()
    }
}

/** This photo for the phone's gallery. */
fun Bitmap.toJpeg(): ByteArray = encoded(Bitmap.CompressFormat.JPEG, 92)

private fun Bitmap.encoded(format: Bitmap.CompressFormat, quality: Int): ByteArray {
    val out = ByteArrayOutputStream()
    check(compress(format, quality, out)) { "photo not encoded" }
    return out.toByteArray()
}

@Suppress("DEPRECATION")
private val webp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP
