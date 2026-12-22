package com.streamwizard.irl.auth

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Wall-clock token watchdog while a stream holds the foreground (SWIRL-94): runs [check] at
 * once and then every [intervalMs] until [stop]. supabase-kt schedules its auto-refresh with
 * `delay()` on the monotonic clock, which stands still while the CPU sleeps, whereas the token
 * expiry is wall-clock; [check] compares against the wall clock
 * ([SessionRefresher.refreshIfExpiringSoon]).
 *
 * Never throws and never stops the stream: anything [check] throws (except this job's own
 * cancellation) goes to [onError] and the next round runs as planned.
 */
class TokenWatchdog(
    private val scope: CoroutineScope,
    private val check: suspend () -> Unit,
    private val onError: (Throwable) -> Unit,
    private val intervalMs: Long = INTERVAL_MS,
) {
    private var job: Job? = null

    val isRunning: Boolean @Synchronized get() = job?.isActive == true

    @Synchronized
    fun start() {
        if (job?.isActive == true) return
        job = scope.launch {
            while (true) {
                try {
                    check()
                } catch (e: CancellationException) {
                    currentCoroutineContext().ensureActive() // our own stop: end the loop
                    onError(e) // a stray cancellation from inside check(): keep watching
                } catch (e: Throwable) {
                    onError(e)
                }
                delay(intervalMs)
            }
        }
    }

    @Synchronized
    fun stop() {
        job?.cancel()
        job = null
    }

    companion object {
        const val INTERVAL_MS = 60_000L
    }
}
