package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.stream.describeSessionResult
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.net.EndSessionResult
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionApi
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.settings.StreamDelay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class SessionDebugState(
    val busy: Boolean = false,
    val session: LiveSession? = null,
    val message: String? = null,
)

/**
 * Holds the debug screen's session in memory only; the secret is wiped on end and on clear.
 * [streamDelayMs]: the saved stream delay the create request asks for (SWIRL-374); [keyId]: the
 * saved ingest key pick (SWIRL-400; null: the account's only key); [latencyMaxMs]: the auto-grow
 * max (SWIRL-392; null: off).
 */
class SessionDebugViewModel(
    private val api: LiveSessionApi,
    private val streamDelayMs: () -> Int = { StreamDelay.DEFAULT_MS },
    private val keyId: () -> String? = { null },
    private val latencyMaxMs: () -> Int? = { null },
) : ViewModel() {

    private val _state = MutableStateFlow(SessionDebugState())
    val state: StateFlow<SessionDebugState> = _state.asStateFlow()

    fun getSession() {
        if (_state.value.busy) return
        _state.value.session?.wipe()
        _state.value = SessionDebugState(busy = true)
        viewModelScope.launch {
            _state.value = when (val result = api.createSession(keyId(), latencyMs = streamDelayMs(), latencyMaxMs = latencyMaxMs())) {
                is LiveSessionResult.Success -> SessionDebugState(session = result.session)
                else -> SessionDebugState(message = describeSessionResult(result))
            }
        }
    }

    fun endSession() {
        val session = _state.value.session ?: return
        if (_state.value.busy) return
        _state.value = _state.value.copy(busy = true)
        viewModelScope.launch {
            val result = api.endSession(session.sessionId)
            session.wipe()
            _state.value = SessionDebugState(
                message = when (result) {
                    EndSessionResult.Ended -> "Session ended"
                    is EndSessionResult.AuthFailure -> "Not signed in: session not ended on the server (secret wiped locally)"
                    else -> "Could not end session on the server (secret wiped locally)"
                },
            )
        }
    }

    override fun onCleared() {
        _state.value.session?.wipe()
    }
}
