package com.streamwizard.irl.chat

import com.streamwizard.irl.phone.PhoneCommand
import com.streamwizard.irl.switcher.SwitcherStatus
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.flow.update

/** The chat socket's state for the panel's hint. OFFLINE: no usable network, waiting for one. */
enum class ChatConnection { OFF, OFFLINE, CONNECTING, CONNECTED }

/** The chat lines (oldest first, at most [maxLines]) and the socket's state; thread-safe. */
class ChatFeed(private val maxLines: Int = MAX_LINES) {
    private val _lines = MutableStateFlow(emptyList<ChatLine>())
    val lines: StateFlow<List<ChatLine>> = _lines.asStateFlow()

    private val _connection = MutableStateFlow(ChatConnection.OFF)
    val connection: StateFlow<ChatConnection> = _connection.asStateFlow()

    private val _switcher = MutableSharedFlow<SwitcherStatus>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** The auto switcher's status frames (SWIRL-491), each one (a heartbeat repeats the last). */
    val switcher: SharedFlow<SwitcherStatus> = _switcher

    private val _phone = MutableSharedFlow<PhoneCommand>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** What workflows ask this phone. */
    val phone: SharedFlow<PhoneCommand> = _phone

    fun apply(update: ChatUpdate) {
        when (update) {
            is ChatUpdate.Switcher -> _switcher.tryEmit(update.status)
            is ChatUpdate.Phone -> _phone.tryEmit(update.command)
            else -> _lines.update { lines -> applyTo(lines, update) }
        }
    }

    private fun applyTo(lines: List<ChatLine>, update: ChatUpdate) =
        when (update) {
            // EventSub delivers at least once, and a follow without followed_at repeats its id: one line per id.
            is ChatUpdate.Add -> if (lines.any { it.id == update.line.id }) lines else (lines + update.line).takeLast(maxLines)
            is ChatUpdate.Delete -> lines.filterNot { it.id == update.messageId }
            // A ban or timeout takes every line of the user: their cheer or resub lines carry their words too.
            is ChatUpdate.ClearUser -> lines.filterNot { it.userId == update.userId }
            ChatUpdate.ClearAll -> emptyList()
            is ChatUpdate.Switcher, is ChatUpdate.Phone -> lines
        }

    fun setConnection(state: ChatConnection) {
        _connection.value = state
    }

    fun clear() {
        _lines.value = emptyList()
    }

    companion object {
        const val MAX_LINES = 200
    }
}

/** How often the chat UI takes new lines at most (SWIRL-367): a busy chat recomposes 5 times a second, not per line. */
const val CHAT_UI_BATCH_MS = 200L

/**
 * At most one value per [periodMs]: the first at once, then the latest that came during the pause.
 * The last value is never lost; values in between are skipped.
 */
fun <T> Flow<T>.batched(periodMs: Long = CHAT_UI_BATCH_MS): Flow<T> = conflate().transform {
    emit(it)
    delay(periodMs)
}
