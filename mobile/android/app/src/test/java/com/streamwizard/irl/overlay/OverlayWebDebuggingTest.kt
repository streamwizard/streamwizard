package com.streamwizard.irl.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OverlayWebDebuggingTest {
    @Test
    fun releaseStartsOffAgainAfterARestart() {
        val applied = mutableListOf<Boolean>()
        val before = OverlayWebDebugging(startOn = false) { applied += it }
        before.set(true)
        assertTrue(before.state.value)
        assertEquals(listOf(true), applied)

        // A new process builds a new holder: nothing was saved, so it is off again.
        assertFalse(OverlayWebDebugging(startOn = false) { applied += it }.state.value)
    }

    @Test
    fun releaseActivityStartTurnsItOffInALiveProcess() {
        val d = OverlayWebDebugging(startOn = false) {}
        d.set(true)
        d.resetOnStart(debug = false)
        assertFalse(d.state.value)
    }

    @Test
    fun debugStartsOnAndStaysOn() {
        val d = OverlayWebDebugging(startOn = true) {}
        d.resetOnStart(debug = true)
        assertTrue(d.state.value)
    }

    @Test
    fun noWebViewProviderKeepsTheSwitchOffWithoutACrash() {
        val d = OverlayWebDebugging(startOn = false) { throw IllegalStateException("no WebView provider") }
        d.set(true)
        assertFalse(d.state.value)
    }
}
