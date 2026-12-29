package com.streamwizard.irl.media

import android.content.Context
import androidx.core.content.edit

/**
 * Whether streams start with the GL stage for the photo countdown viewers see. Only the stage can
 * draw it, and starting the stage while live interrupts the video for a moment, which a photo must
 * never do. So the first countdown for viewers shows on the phone alone, and from the next stream
 * on the stage is there from the start; until none was asked for [KEEP_MS].
 */
object ViewerCountdown {
    private const val FILE = "viewer_countdown"
    private const val KEY_ASKED = "asked_ms"
    private const val KEEP_MS = 30L * 24 * 60 * 60 * 1000

    fun asked(context: Context) = prefs(context).edit { putLong(KEY_ASKED, System.currentTimeMillis()) }

    fun expected(context: Context): Boolean = expected(prefs(context).getLong(KEY_ASKED, 0L), System.currentTimeMillis())

    internal fun expected(askedMs: Long, nowMs: Long): Boolean = askedMs > 0L && nowMs - askedMs < KEEP_MS

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}

/** Any thread: the countdown before a photo in the stream's picture, from the next frame; 0: none. Without a stage viewers do not see it. */
internal fun CameraEncodePipeline.showViewerCountdown(seconds: Int) {
    video.countdown = seconds
}
