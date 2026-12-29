package com.streamwizard.irl.phone

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.media.gl.VIEWER_FLASH
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Why there is no photo, as rest-api knows it (`PHONE_PHOTO_PROBLEMS`). */
enum class PhotoProblem(val wire: String) { NOT_LIVE("not_live"), COVERED("covered"), FAILED("failed") }

/** Why no photo can be taken of [this] stream now; null: it can. */
internal fun StreamState.photoProblem(): PhotoProblem? = when {
    phase != StreamPhase.STREAMING -> PhotoProblem.NOT_LIVE
    cover != StreamCover.None -> PhotoProblem.COVERED
    else -> null
}

/** The number on the live view, and whether viewers are meant to see it too. */
data class PhotoCountdown(val seconds: Int, val viewersSee: Boolean)

/** The stream as [StreamPhoto] uses it. */
interface PhotoStream {
    fun problem(): PhotoProblem?
    /** The countdown in the picture viewers get; 0: none; [VIEWER_FLASH]: the flash of a photo. */
    fun showViewers(seconds: Int)
    /**
     * Takes the cameras' picture as photo [id]; false: there was none. Once it is taken it goes to the
     * streamer's media by itself, and to the phone's gallery when [keep].
     */
    suspend fun shoot(id: String, keep: Boolean): Boolean
}

/**
 * A photo of the stream for a workflow, taken and sent by the phone: the cameras' picture, without
 * the browser sources drawn over it. One at a time. No photo: [report] says why.
 *
 * The flash, the click and the last buzz come a moment after the photo: they must not light it up
 * (the front camera), shake it or be in it.
 */
class StreamPhoto(
    private val stream: PhotoStream,
    private val cues: PhotoCues,
    private val report: suspend (id: String, problem: PhotoProblem) -> Unit,
) {
    private val turn = Mutex()
    private val _countdown = MutableStateFlow<PhotoCountdown?>(null)

    /** For the live view; null: none runs. */
    val countdown: StateFlow<PhotoCountdown?> = _countdown

    private val _taken = MutableStateFlow(0)

    /** Photos taken so far: the live view flashes when it goes up. */
    val taken: StateFlow<Int> = _taken

    suspend fun take(photo: PhoneCommand.Photo) = turn.withLock {
        countDown(photo)
        // Again after the countdown: the stream may have stopped, or the privacy screen may be on.
        stream.problem()?.let { return@withLock report(photo.id, it) }
        // The camera's pictures arrive a moment after they were taken: one from now could be from before zero.
        delay(CAMERA_DELAY_MS)
        if (!stream.shoot(photo.id, photo.keep)) return@withLock report(photo.id, stream.problem() ?: PhotoProblem.FAILED)
        celebrate(photo)
    }

    private suspend fun celebrate(photo: PhoneCommand.Photo) {
        _taken.value++
        cues.taken(photo.sound, photo.buzz)
        // Without a countdown the step doesn't ask who sees it: viewers see nothing.
        if (!photo.viewersSee || photo.countdownS == 0) return
        stream.showViewers(VIEWER_FLASH)
        try {
            delay(VIEWER_FLASH_MS)
        } finally {
            stream.showViewers(0)
        }
    }

    private suspend fun countDown(photo: PhoneCommand.Photo) {
        try {
            for (left in photo.countdownS downTo 1) {
                if (stream.problem() != null) return
                _countdown.value = PhotoCountdown(left, photo.viewersSee)
                if (photo.viewersSee) stream.showViewers(left)
                cues.tick(photo.sound, photo.buzz)
                delay(1_000)
            }
        } finally {
            _countdown.value = null
            if (photo.viewersSee) stream.showViewers(0)
        }
    }

    private companion object {
        const val CAMERA_DELAY_MS = 100L
        /** Longer than the flash itself, which fades by its own clock. */
        const val VIEWER_FLASH_MS = 600L
    }
}
