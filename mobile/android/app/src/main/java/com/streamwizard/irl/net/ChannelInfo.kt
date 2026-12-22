package com.streamwizard.irl.net

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf

/** The streamer's Twitch channel while it is live (SWIRL-296): viewer count and stream title, read-only. */
data class ChannelInfo(val viewers: Long, val title: String)

/**
 * Where the live view gets [ChannelInfo] (SWIRL-120); it asks every half minute while streaming.
 * Null: the channel is not live, or not known. No real source exists yet: it needs a rest-api
 * endpoint that reads the StreamWizard account's Twitch connection (same accounts as the web app).
 */
fun interface ChannelInfoSource {
    suspend fun current(): ChannelInfo?

    companion object {
        /** Until the real source exists: nothing shows. */
        val NONE = ChannelInfoSource { null }

        /** At least one refresh a minute; half that keeps a slow answer inside it. */
        const val REFRESH_MS = 30_000L
    }
}

/**
 * While [active] is true: [ChannelInfoSource.current] at once, then every [everyMs]. Null while not
 * active. One failed ask keeps the last answer; two in a row give null (the plate then shows
 * nothing, never an error).
 */
fun ChannelInfoSource.polled(active: Flow<Boolean>, everyMs: Long = ChannelInfoSource.REFRESH_MS): Flow<ChannelInfo?> =
    polledWhile(active, everyMs, ::current)

/** [ChannelInfoSource.polled] for any source: also the Cloud OBS state (SWIRL-414). */
@OptIn(ExperimentalCoroutinesApi::class)
fun <T> polledWhile(active: Flow<Boolean>, everyMs: Long, current: suspend () -> T?): Flow<T?> =
    active.distinctUntilChanged().flatMapLatest { on ->
        if (!on) {
            flowOf(null)
        } else {
            flow {
                var last: T? = null
                var failed = 0
                while (true) {
                    try {
                        last = current()
                        failed = 0
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        if (++failed >= 2) last = null
                    }
                    emit(last)
                    delay(everyMs)
                }
            }
        }
    }

/** SWIRL-120: fake viewers and title for previews and the debug fake source (`src/debug`). */
internal val FAKE_CHANNEL = ChannelInfo(1_234, "IRL walk through Amsterdam, chat picks the route at every corner")
