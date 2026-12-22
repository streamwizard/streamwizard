package com.streamwizard.irl.ui.screens.live

/** What a tap on Go live does (SWIRL-378). */
internal sealed interface GoLiveCheck {
    /** Start the stream. */
    data object Go : GoLiveCheck

    /** Something is missing that does not block Go live: say it (with its fix); the next tap goes. */
    data class Warn(val note: PreLiveNote) : GoLiveCheck

    /** Go live is off: say why (with its fix). */
    data class Blocked(val note: PreLiveNote) : GoLiveCheck
}

/** What is missing but does not block Go live, most important first: no internet, then no mic. */
internal fun goLiveWarnings(state: LiveState): List<PreLiveNote> = listOfNotNull(
    NO_INTERNET.takeIf { state.networks?.isEmpty() == true }, // null networks: unknown, not offline
    NO_MIC.takeIf { !state.micGranted },
)

/** The first [goLiveWarnings]; null when nothing is missing. */
internal fun goLiveWarning(state: LiveState): PreLiveNote? = goLiveWarnings(state).firstOrNull()

internal val NO_MIC = PreLiveNote("No mic: the stream will be silent", PreLiveAction.GRANT_MIC)

/**
 * A tap on Go live: [GoLiveCheck.Blocked] while it is off, else a warning for the first missing
 * soft item not in [warned] (the warnings passed while the hint still shows), else go. So with
 * internet and mic both missing: internet, then mic, then live.
 */
internal fun goLiveCheck(state: LiveState, warned: Set<PreLiveNote>): GoLiveCheck {
    goLiveBlockedReason(state)?.let { return GoLiveCheck.Blocked(it) }
    return goLiveWarnings(state).firstOrNull { it !in warned }?.let { GoLiveCheck.Warn(it) } ?: GoLiveCheck.Go
}
