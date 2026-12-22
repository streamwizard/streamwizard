package com.streamwizard.irl.net

import android.util.Log
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.VideoEncoderControl
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

/** Sends one encoded frame; false when it was dropped. Must not block. */
fun interface FrameUplink {
    fun send(frame: EncodedFrame): Boolean
}

/**
 * The sender's state as the app sees it: [IDLE] before [ProtocolUplink.start], [STARTING] while
 * `nativeCreate` runs (DNS, socket), then the native states.
 */
enum class UplinkState {
    IDLE,
    STARTING,
    CONNECTING,
    CONNECTED,
    DISCONNECTED,
    STOPPED,
    FAILED,
    ;

    companion object {
        /** `onState` / `stats[0]`: 0 connecting, 1 connected, 2 disconnected, 3 stopped, 4 failed. */
        fun fromNative(value: Int): UplinkState = when (value) {
            0 -> CONNECTING
            1 -> CONNECTED
            2 -> DISCONNECTED
            3 -> STOPPED
            else -> FAILED
        }
    }
}

/** `stats[1]` when the state is failed (`crates/phone-ffi/README.md`). */
enum class SenderFailReason(val wireValue: Long, val label: String) {
    NO_ANSWER(1, "no answer from the ingest"),
    COUNTER_EXHAUSTED(2, "transmit counter exhausted (new session needed)"),
    INTERNAL(3, "internal error"),
    ;

    companion object {
        fun fromNative(value: Long): SenderFailReason? = entries.firstOrNull { it.wireValue == value }
    }
}
