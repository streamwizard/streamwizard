package com.streamwizard.irl.workflows

import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What a pressed button shows. */
enum class PressState { SENDING, SENT }

data class WorkflowButtonsView(
    /** Null: not read yet, or [loadFailed]. */
    val buttons: List<WorkflowButton>? = null,
    /** The last read failed; [buttons] keeps what an earlier one gave. */
    val loadFailed: Boolean = false,
    /** Off: signed out, or a server without the buttons. Nothing shows. */
    val available: Boolean = true,
    val presses: Map<String, PressState> = emptyMap(),
)

/**
 * The workflow buttons of one live screen, so another account's never show. Main thread only.
 *
 * @param scope outlives the screen: leaving it right after a tap does not cancel the press.
 */
class WorkflowButtons(
    private val api: WorkflowButtonsBackend,
    private val scope: CoroutineScope,
    private val newPressId: () -> String = { UUID.randomUUID().toString() },
) {
    private val _view = MutableStateFlow(WorkflowButtonsView())
    val view: StateFlow<WorkflowButtonsView> = _view.asStateFlow()

    suspend fun load() {
        val result = api.list()
        _view.update {
            when (result) {
                is WorkflowButtonsResult.Ok -> it.copy(buttons = result.buttons, loadFailed = false, available = true)
                WorkflowButtonsResult.Failure -> it.copy(loadFailed = true)
                WorkflowButtonsResult.NotSignedIn, WorkflowButtonsResult.Unsupported -> WorkflowButtonsView(available = false)
            }
        }
    }

    /** Does nothing while the button's last press is still on it: a double tap is one press. [say] gets why it failed. */
    fun press(button: WorkflowButton, say: (String) -> Unit) {
        if (button.id in _view.value.presses) return
        // Before the launch: a second tap in the same frame does nothing.
        mark(button.id, PressState.SENDING)
        scope.launch {
            try {
                val pressId = newPressId()
                var result = api.press(button.id, pressId)
                // It may have arrived. The same id again starts nothing twice.
                if (result == PressResult.NO_ANSWER) result = api.press(button.id, pressId)
                if (result == PressResult.SENT) {
                    mark(button.id, PressState.SENT)
                    delay(SENT_SHOWS_MS)
                } else {
                    say(problem(button, result))
                    if (result == PressResult.GONE) load()
                }
            } finally {
                _view.update { it.copy(presses = it.presses - button.id) }
            }
        }
    }

    private fun mark(id: String, state: PressState) = _view.update { it.copy(presses = it.presses + (id to state)) }

    private fun problem(button: WorkflowButton, result: PressResult) = when (result) {
        PressResult.NOT_SIGNED_IN -> "Sign in again to use your buttons"
        PressResult.GONE -> "\"${button.name}\" is switched off on the website"
        PressResult.RATE_LIMITED -> "Too many taps. Wait a minute"
        PressResult.NO_ANSWER -> "No internet. \"${button.name}\" may not have started"
        else -> "\"${button.name}\" did not start. Try again"
    }

    internal companion object {
        /** How long the check mark shows. */
        const val SENT_SHOWS_MS = 1_500L
    }
}
