package com.streamwizard.irl.media.gl

import java.nio.ByteBuffer

/**
 * A camera's first frames after it opens can be black (AE not started yet): SWIRL-293 saw 1–3
 * black frames in OBS at a camera flip. The GL stage reads a few rows of each of a new input's
 * first frames ([DARK_SKIP_MAX] at most, so a dark scene still goes through) and drops a frame
 * whose every R, G and B value is below [DARK_LEVEL].
 */
const val DARK_LEVEL = 20

/** At most this many frames of a new input are checked (about 0.33 s at 30 fps). */
const val DARK_SKIP_MAX = 10

/** Whether every pixel of [rgba] (RGBA bytes, from index 0 to its limit) is darker than [level] in R, G and B. */
fun isDarkFrame(rgba: ByteBuffer, level: Int = DARK_LEVEL): Boolean {
    var i = 0
    while (i + 2 < rgba.limit()) {
        if ((rgba.get(i).toInt() and 0xFF) >= level || (rgba.get(i + 1).toInt() and 0xFF) >= level || (rgba.get(i + 2).toInt() and 0xFF) >= level) return false
        i += 4
    }
    return true
}
