package com.streamwizard.irl.stream

import java.io.IOException

/**
 * Gets complete recording parts into the gallery (SWIRL-122), by MediaStore id. A part is saved as
 * complete ([load], [save]) before the gallery is asked, so one it does not take is published at
 * the next start instead of being deleted with the parts that never closed ([settle]).
 */
internal class PartPublisher(
    private val load: () -> Set<Long>,
    private val save: (Set<Long>) -> Unit,
    /** Whether the row is in the gallery now; false or an exception: not. */
    private val publishRow: (Long) -> Boolean,
    private val deleteRow: (Long) -> Boolean,
    private val pause: (Long) -> Unit = Thread::sleep,
) {
    data class Settled(val published: Int, val deleted: Int)

    /** Complete parts of the process before. */
    private val left = load()

    /** Recorder thread, once the file of part [id] is complete. Throws when the gallery still does not take it. */
    fun publish(id: Long) {
        update { it + id }
        val failed = tryPublish(id) ?: return
        throw IOException("the gallery did not take the part", failed.exceptionOrNull())
    }

    /** At the start: the parts of the process before that are still [pending] are published if complete, else deleted. */
    fun settle(pending: List<Long>): Settled {
        val (complete, unfinished) = pending.partition { it in left }
        // Published or deleted by hand meanwhile: nothing left to do for those.
        update { it - (left - complete.toSet()) }
        return Settled(complete.count { tryPublish(it) == null }, unfinished.count(deleteRow))
    }

    /** Null once [id] is published, else the last try's result. */
    private fun tryPublish(id: Long): Result<Boolean>? {
        var result = runCatching { publishRow(id) }
        for (wait in RETRY_WAITS_MS) {
            if (result.getOrDefault(false)) break
            pause(wait)
            result = runCatching { publishRow(id) }
        }
        if (!result.getOrDefault(false)) return result
        update { it - id }
        return null
    }

    /** The recorder thread and the start's clean-up both come here. */
    @Synchronized
    private fun update(change: (Set<Long>) -> Set<Long>) = save(change(load()))

    private companion object {
        /** About a second in all: the recorder's queue holds the frames meanwhile. */
        val RETRY_WAITS_MS = listOf(200L, 800L)
    }
}
