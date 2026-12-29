package com.streamwizard.irl.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * One thing a workflow changes for a while ([state], changed with [set]) and that goes back by
 * itself, also without a connection. Not once somebody changed it meanwhile: what the streamer
 * does by hand stays. A second change before the first went back still goes back to what it was
 * before the first. Main thread, like [scope], which must post and not run at once: a change made
 * in two steps is then seen as one.
 */
internal class Held<T : Any>(
    private val state: Flow<T?>,
    private val scope: CoroutineScope,
    private val set: (T) -> Unit,
) {
    private var job: Job? = null
    private var before: T? = null

    /** From [now] to [to]; back after [backAfterS] seconds, 0: never. */
    fun change(now: T, to: T, backAfterS: Int) {
        val from = cancel() ?: now
        if (now != to) set(to)
        if (backAfterS == 0 || from == to) return
        before = from
        job = scope.launch {
            // The camera takes a moment. It never got there: nothing to put back.
            withTimeoutOrNull(SETTLE_MS) { state.first { it == to } } ?: return@launch
            val changed = withTimeoutOrNull(backAfterS * 1_000L) { state.first { it != to }; true } ?: false
            if (!changed) set(from)
        }
    }

    /** Nothing goes back any more; what it would have gone back to, or null. */
    fun cancel(): T? {
        val from = before.takeIf { job?.isActive == true }
        job?.cancel()
        before = null
        return from
    }

    private companion object {
        const val SETTLE_MS = 5_000L
    }
}
