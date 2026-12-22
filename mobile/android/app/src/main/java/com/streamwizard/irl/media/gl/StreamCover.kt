package com.streamwizard.irl.media.gl

/**
 * What viewers see instead of the camera (SWIRL-379): a card the phone draws into the stream.
 * [Privacy] is layer 1 of the privacy button (architecture §7.2, SWIRL-51): phone-local, no
 * network. The camera keeps running and its frames keep the stream's timing; only the picture
 * changes. One at a time.
 */
enum class StreamCover { None, Privacy, StartingSoon }

/** How a stream frame is drawn ([coverDraw]). */
internal enum class CoverDraw {
    /** The camera picture (PiP and the web overlay included), checked for black while it is new. */
    CAMERA,

    /** The cover card; never checked for black, no overlay on it. */
    CARD,

    /** The card's background alone: the card is not latched yet, the camera must still not show. */
    FILL,
}

/** The stream frame for [cover], with the card's picture [cardReady] or not yet. */
internal fun coverDraw(cover: StreamCover, cardReady: Boolean): CoverDraw = when {
    cover == StreamCover.None -> CoverDraw.CAMERA
    cardReady -> CoverDraw.CARD
    else -> CoverDraw.FILL
}

/**
 * Whether the stage builds [cover]'s card now: a cover is on, the card it has ([have]) is another
 * one, and the card has not failed for this cover already ([failedFor]: no rebuild every frame).
 */
internal fun coverCardBuild(cover: StreamCover, have: StreamCover?, failedFor: StreamCover?): Boolean =
    cover != StreamCover.None && have != cover && failedFor != cover
