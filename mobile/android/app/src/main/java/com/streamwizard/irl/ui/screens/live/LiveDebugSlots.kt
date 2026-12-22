package com.streamwizard.irl.ui.screens.live

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf

/**
 * Debug-only parts of the live view (the bad-connection test, SWIRL-493), from
 * `liveDebugSlotsForBuild` in `src/debug`; a release build provides none, so it has neither.
 */
internal class LiveDebugSlots(
    /** The first line of the links plate; draws nothing while no test runs. */
    val linksPlateLine: @Composable () -> Unit,
    /** The last group of the Link details sheet. */
    val linkDetailsGroup: @Composable () -> Unit,
)

/** Provided once at the app's root (MainActivity); null: none. */
internal val LocalLiveDebug = staticCompositionLocalOf<LiveDebugSlots?> { null }
