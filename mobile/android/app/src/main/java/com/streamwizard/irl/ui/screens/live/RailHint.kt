package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * The short hint by the rail ("Hold to stop", why Go live is off, …, SWIRL-371): [show] puts it up
 * for [ms]; every [show] restarts that, also with the same text ([shows] counts them). A note with
 * a fix, and a Go live warning, stay [HINT_WITH_FIX_MS] (SWIRL-378), so there is time to tap.
 */
@Stable
internal class RailHint {
    var note by mutableStateOf<PreLiveNote?>(null)
        private set
    val text: String? get() = note?.text

    /** The Go live warnings passed while the hint shows: a tap on Go live skips them (SWIRL-378). */
    var warned by mutableStateOf(emptySet<PreLiveNote>())
        private set
    var ms by mutableLongStateOf(RAIL_HINT_MS)
        private set
    var shows by mutableIntStateOf(0)
        private set

    fun show(hint: String) = showNote(PreLiveNote(hint))

    fun showNote(hint: PreLiveNote) {
        warned = emptySet()
        put(hint, if (hint.action != null) HINT_WITH_FIX_MS else RAIL_HINT_MS)
    }

    /**
     * A Go live warning: the note, how to go anyway, and its fix. When [shownAlready] (the pre-live
     * note says the same), only how to go anyway, so the screen does not show it twice.
     */
    fun warn(warning: PreLiveNote, shownAlready: Boolean) {
        warned = warned + warning
        put(if (shownAlready) PreLiveNote(GO_ANYWAY) else warning.copy(text = "${warning.text}\n$GO_ANYWAY"), HINT_WITH_FIX_MS)
    }

    fun clear() {
        note = null
        warned = emptySet()
    }

    /** A tap on Go live (dimmed or not): go, warn first, or say why it is off ([goLiveCheck]); [preLive]: the note on screen. */
    fun goLiveTap(state: LiveState, preLive: PreLiveNote?, onGoLive: () -> Unit) {
        when (val check = goLiveCheck(state, warned)) {
            GoLiveCheck.Go -> {
                clear()
                onGoLive()
            }
            is GoLiveCheck.Warn -> warn(check.note, shownAlready = check.note == preLive)
            is GoLiveCheck.Blocked -> showNote(check.note)
        }
    }

    private fun put(hint: PreLiveNote, forMs: Long) {
        note = hint
        ms = forMs
        shows++
    }
}

internal const val RAIL_HINT_MS = 2_000L

/** A hint with a fix button, and so the time for a second tap on Go live after a warning. */
internal const val HINT_WITH_FIX_MS = 5_000L

/** The second line of a Go live warning. */
internal const val GO_ANYWAY = "Tap Go live again to go anyway"
