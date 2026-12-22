package com.streamwizard.irl.switcher

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The Switcher tab's edits (SWIRL-491): a tap shows at once and saves at once; the stepper saves
 * once it rests for [debounceMs]. A failed save puts the last saved values back ([confirmed]) and
 * says so. Saves go out one at a time, in order, so an older answer never wins. Main thread.
 */
class SwitcherEditor(
    private val scope: CoroutineScope,
    /** The last values the server confirmed. */
    private val confirmed: StateFlow<SwitcherSettings?>,
    /** Sends a change; an Ok updates [confirmed]. */
    private val save: suspend (SwitcherChange) -> SwitcherResult,
    private val debounceMs: Long = STEPPER_DEBOUNCE_MS,
) {
    /** [pending]: shown until the server answers; [message]: what the last save did, in words. */
    data class State(val pending: SwitcherSettings? = null, val saving: Boolean = false, val message: String? = null)

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val order = Mutex()
    private var edits = 0
    private var inFlight = 0
    private var stepJob: Job? = null

    /** What the tab shows: the edit on its way, else the saved values. */
    fun shown(): SwitcherSettings? = _state.value.pending ?: confirmed.value

    fun pickPlace(id: String) {
        val base = shown() ?: return
        // The plain place already: nothing to save. A changed frozen time on it goes back to the place's own.
        if (base.place == id && base.placeFrozenS == null) return
        stepJob?.cancel()
        val edit = begin(base.withPlace(id))
        scope.launch { send(edit, SwitcherChange.Place(id)) }
    }

    /** The stepper's minus (-1) or plus (+1). */
    fun step(delta: Int) {
        val base = shown() ?: return
        val next = base.withFrozen(base.frozenS + delta)
        if (next.frozenS == base.frozenS) return
        stepJob?.cancel()
        val edit = begin(next)
        // Only the wait is cancelled by the next tap, never a save on its way.
        stepJob = scope.launch {
            delay(debounceMs)
            scope.launch { send(edit, SwitcherChange.FrozenTime(next.frozenS)) }
        }
    }

    /** Another account, or the tab gone: nothing pending stays. */
    fun reset() {
        stepJob?.cancel()
        edits++
        _state.value = State()
    }

    private fun begin(optimistic: SwitcherSettings): Int {
        _state.update { it.copy(pending = optimistic, message = null) }
        return ++edits
    }

    private suspend fun send(edit: Int, change: SwitcherChange) = order.withLock {
        // A newer edit came while this one waited its turn: that one goes instead.
        if (edit != edits) return@withLock
        inFlight++
        _state.update { it.copy(saving = true) }
        val result = try {
            save(change)
        } finally {
            inFlight--
        }
        _state.update { st ->
            when {
                // A newer edit is on its way or waiting: it decides what shows.
                edit != edits -> st.copy(saving = inFlight > 0)
                result is SwitcherResult.Ok -> State(saving = inFlight > 0, message = SAVED)
                else -> State(saving = inFlight > 0, message = failureText(result))
            }
        }
    }

    companion object {
        const val STEPPER_DEBOUNCE_MS = 700L
        const val SAVING = "Saving…"
        const val SAVED = "Saved. The switcher uses it within a second."

        /** Why a save failed; the last saved values show again. */
        fun failureText(result: SwitcherResult): String = when (result) {
            SwitcherResult.RateLimited -> "Not saved, too many changes. Wait a moment and try again."
            SwitcherResult.NotSignedIn -> "Not saved. Sign in again to save."
            SwitcherResult.Off, SwitcherResult.NoSetup -> "Not saved. The auto switcher is off on the website."
            SwitcherResult.NoPlan -> "Not saved. This needs an active Cloud OBS plan. Check your plan on the website."
            SwitcherResult.NoOwnValues -> "Not saved. Set your own values on the website first."
            SwitcherResult.Changed -> "Not saved. Try again."
            else -> "Not saved. Check your connection and try again."
        }
    }
}
