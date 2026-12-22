package com.streamwizard.irl.media.camera

/** `OutputConfiguration.MIRROR_MODE_NONE` (API 33). */
const val MIRROR_MODE_NONE = 1

/** `OutputConfiguration.MIRROR_MODE_H` (API 33). */
const val MIRROR_MODE_H = 2

/**
 * How far the app controls the front camera's preview mirroring (SWIRL-107). The stream is never
 * mirrored: the encoder output gets `MIRROR_MODE_NONE` on API 33+, and below that the system's
 * default (`MIRROR_MODE_AUTO` behaviour) does not mirror a MediaCodec surface.
 */
enum class MirrorSupport(val note: String?) {
    /** API 36+: a mirror mode per surface, also on the shared encoder output. */
    FULL(null),

    /** API 33–35: only a preview with its own camera stream can be mirrored; a shared preview is not. */
    UNSHARED_ONLY("Android 13–15: no mirror while the preview shares the encoder's camera stream"),

    /** Below API 33 the system decides (usually mirrored). */
    SYSTEM("Android 12 and older: the system decides"),
    ;

    companion object {
        fun of(sdkInt: Int): MirrorSupport = when {
            sdkInt >= 36 -> FULL
            sdkInt >= 33 -> UNSHARED_ONLY
            else -> SYSTEM
        }
    }
}

/** Mirror mode for the encoder output: never mirrored; null below API 33 (no API, not mirrored). */
fun encoderMirrorMode(sdkInt: Int): Int? = if (sdkInt >= 33) MIRROR_MODE_NONE else null

/**
 * Mirror mode for the camera's own preview output (SWIRL-403: only without an encoder), or null
 * to leave it alone: below API 33 there is no API. A front camera preview is mirrored when
 * [mirrorWanted]; a back camera preview never.
 */
fun previewMirrorMode(sdkInt: Int, front: Boolean, mirrorWanted: Boolean): Int? = when {
    sdkInt < 33 -> null
    front && mirrorWanted -> MIRROR_MODE_H
    else -> MIRROR_MODE_NONE
}

/**
 * Whether the front preview's buffer comes out upside down (SWIRL-107). The framework's buffer
 * transform for a front camera (sensor 270) is FLIP_H then ROT_270 when mirrored, plain ROT_270
 * with `MIRROR_MODE_NONE`: a left-right flip in sensor space, which on screen is the mirrored
 * picture flipped top-bottom, so the unmirrored picture turned 180 on every display rotation
 * (seen on the S24 and the stock API 36 emulator). Same for sensor 90; a sensor at 0/180 flips
 * left-right on screen, so nothing is turned.
 * [appliedMode] is the mode the preview really got (null: none set, or rejected: the output's
 * mirrored default).
 */
fun previewUpsideDown(sdkInt: Int, front: Boolean, sensorOrientation: Int, appliedMode: Int?): Boolean = when {
    !front || sdkInt < 33 || sensorOrientation % 180 == 0 -> false
    else -> appliedMode == MIRROR_MODE_NONE
}
