package com.streamwizard.irl.phone

import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the server says about one piece. */
sealed interface PieceAnswer {
    /** This much of the photo is in. */
    data class Have(val bytes: Int) : PieceAnswer
    data object Done : PieceAnswer
    /** It never takes this photo. */
    data object Refused : PieceAnswer
    /** Bad connection, or the server is busy. */
    data object Later : PieceAnswer
}

/**
 * Photos on their way to the streamer's media. The stream comes first: a photo goes in small pieces,
 * at a tenth of the video's speed, and stops while the stream has trouble ([PhotoLink]).
 *
 * They wait as files, so one that couldn't be sent goes later, also after the app was closed; for a
 * day, as long as the server knows them. The newest goes first: a workflow waits for that one.
 */
class PhotoOutbox(
    private val dir: File,
    private val link: () -> PhotoLink,
    private val send: suspend (id: String, from: Int, size: Int, piece: ByteArray) -> PieceAnswer,
    private val nowMs: () -> Long,
    scope: CoroutineScope,
) {
    private class Progress(var have: Int = 0, var startedOver: Int = 0)

    private val changed = Channel<Unit>(Channel.CONFLATED).apply { trySend(Unit) }
    private val progress = mutableMapOf<String, Progress>()

    init {
        scope.launch { run() }
    }

    /** A worker thread. */
    @Throws(IOException::class)
    fun add(id: String, photo: ByteArray) {
        dir.mkdirs()
        // Under its own name only once it is whole.
        val part = File(dir, "$id.part")
        part.writeBytes(photo)
        if (!part.renameTo(File(dir, id + SUFFIX))) throw IOException("photo not kept")
        changed.trySend(Unit)
    }

    private fun newest(): File? {
        val waiting = dir.listFiles { file -> file.name.endsWith(SUFFIX) }.orEmpty().sortedByDescending { it.lastModified() }
        val (keep, old) = waiting.withIndex().partition { (i, file) -> i < MAX_WAITING && nowMs() - file.lastModified() < KEPT_MS }
        old.forEach { drop(it.value) }
        return keep.firstOrNull()?.value
    }

    private fun drop(file: File) {
        file.delete()
        progress -= file.name
    }

    private suspend fun run() {
        var failures = 0
        while (true) {
            val file = newest()
            if (file == null) {
                changed.receive()
                continue
            }
            val link = link()
            if (link.struggling) {
                delay(LOOK_AGAIN_MS)
                continue
            }
            val photo = runCatching { file.readBytes() }.getOrDefault(ByteArray(0))
            if (photo.isEmpty()) {
                drop(file)
                continue
            }
            val at = progress.getOrPut(file.name) { Progress() }
            // Pieces that keep getting lost on their way end in one that is the whole photo.
            val end = if (at.startedOver >= MAX_START_OVERS) photo.size else minOf(photo.size, at.have + link.pieceBytes)
            val startedMs = nowMs()
            when (val answer = send(file.name.removeSuffix(SUFFIX), at.have, photo.size, photo.copyOfRange(at.have, end))) {
                is PieceAnswer.Have -> {
                    failures = 0
                    if (answer.bytes < end) at.startedOver++
                    val sent = end - at.have
                    at.have = answer.bytes.coerceIn(0, photo.size - 1)
                    link.bytesPerSecond?.let { delay((sent + OVERHEAD_BYTES) * 1_000L / it - (nowMs() - startedMs)) }
                }
                PieceAnswer.Done, PieceAnswer.Refused -> {
                    failures = 0
                    drop(file)
                }
                PieceAnswer.Later -> delay(minOf(FIRST_RETRY_MS shl failures++.coerceAtMost(6), MAX_RETRY_MS))
            }
        }
    }

    private companion object {
        const val SUFFIX = ".webp"
        const val MAX_WAITING = 20
        const val KEPT_MS = 24L * 60 * 60 * 1_000
        const val LOOK_AGAIN_MS = 500L
        const val FIRST_RETRY_MS = 1_000L
        const val MAX_RETRY_MS = 60_000L
        const val MAX_START_OVERS = 3
        /** What a request takes besides the piece itself. */
        const val OVERHEAD_BYTES = 1_000
    }
}
