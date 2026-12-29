package com.streamwizard.irl.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Text for the streamer only. */
data class PhoneMessage(val text: String, val seconds: Int)

/**
 * The messages workflows show the streamer, one at a time: over the live view while that shows,
 * else as a notification ([notify]). A burst keeps the newest [WAITING]. Main thread, like [scope].
 */
class PhoneMessages(scope: CoroutineScope, private val notify: (PhoneMessage) -> Unit) {
    private val queue = Channel<PhoneMessage>(WAITING, BufferOverflow.DROP_OLDEST)
    private val _current = MutableStateFlow<PhoneMessage?>(null)
    val current: StateFlow<PhoneMessage?> = _current.asStateFlow()

    /** Whether the live view shows. */
    var liveShown = false

    init {
        scope.launch {
            for (message in queue) {
                if (!liveShown) {
                    notify(message)
                    continue
                }
                _current.value = message
                withTimeoutOrNull(message.seconds * 1_000L) { _current.first { it == null } }
                _current.value = null
            }
        }
    }

    fun show(message: PhoneMessage) {
        queue.trySend(message)
    }

    /** The streamer tapped it away. */
    fun dismiss() {
        _current.value = null
    }

    /** Sign-out: the messages were for the account that left. */
    fun clear() {
        while (queue.tryReceive().isSuccess) Unit
        dismiss()
    }

    internal companion object {
        const val WAITING = 5
    }
}
