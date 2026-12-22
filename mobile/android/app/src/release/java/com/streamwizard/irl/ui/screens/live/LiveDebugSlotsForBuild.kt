package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.stream.StreamController

/** Release builds: no debug parts in the live view (SWIRL-493). Debug: `src/debug`. */
@Suppress("UNUSED_PARAMETER")
internal fun liveDebugSlotsForBuild(controller: StreamController): LiveDebugSlots? = null
