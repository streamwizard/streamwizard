package com.streamwizard.irl.ui.screens

/**
 * Whether the event log keeps following new lines after a scroll ends: the last line, or the one
 * before it, was on screen. Measured against the line count when the scroll started
 * ([countAtStart]), so lines that arrived during the scroll don't count as "scrolled up".
 */
internal fun followsAfterScroll(lastVisible: Int, countAtStart: Int, countNow: Int): Boolean =
    lastVisible >= minOf(countAtStart, countNow) - 2
