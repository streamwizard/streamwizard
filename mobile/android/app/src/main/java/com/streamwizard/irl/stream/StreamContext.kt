package com.streamwizard.irl.stream

import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow

/** What [StreamController] shares with the parts it is made of. */
internal class StreamContext(
    /** Confined to [mainThread]. */
    val scope: CoroutineScope,
    val mainThread: OwnerThread,
    val state: MutableStateFlow<StreamState>,
    /** Monotonic, microseconds. */
    private val clockUs: () -> Long,
    val wallClock: () -> Instant,
    val log: (String) -> Unit,
) {
    val nowMs: Long get() = clockUs() / 1_000
}
