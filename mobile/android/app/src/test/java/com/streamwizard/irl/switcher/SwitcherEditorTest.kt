package com.streamwizard.irl.switcher

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-491: the Switcher tab saves on tap, debounces the stepper and puts the old value back on a failure. */
class SwitcherEditorTest {
    private val saved = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!
    private val confirmed = MutableStateFlow<SwitcherSettings?>(saved)
    private val sent = mutableListOf<SwitcherChange>()
    private var answer: suspend (SwitcherChange) -> SwitcherResult = { c ->
        val s = confirmed.value!!
        SwitcherResult.Ok(if (c is SwitcherChange.Place) s.withPlace(c.id) else s.withFrozen((c as SwitcherChange.FrozenTime).seconds))
    }

    private fun TestScope.editor() = SwitcherEditor(backgroundScope, confirmed, save = { c ->
        sent += c
        answer(c).also { if (it is SwitcherResult.Ok) confirmed.value = it.settings }
    })

    /** advanceUntilIdle stops when only background work is left: the editor runs there. */
    private fun TestScope.settle() {
        advanceTimeBy(10_000)
        runCurrent()
    }

    @Test
    fun `a place tap shows at once and saves at once`() = runTest {
        val e = editor()
        e.pickPlace("remote")
        assertEquals("remote", e.shown()!!.place)
        runCurrent()
        assertEquals(listOf(SwitcherChange.Place("remote")), sent)
        assertEquals(SwitcherEditor.SAVED, e.state.value.message)
        assertNull(e.state.value.pending)
        assertEquals("remote", confirmed.value!!.place)
        // The plain place again: nothing to save.
        e.pickPlace("remote")
        runCurrent()
        assertEquals(1, sent.size)
    }

    @Test
    fun `the stepper saves once it rests`() = runTest {
        val e = editor()
        e.step(1)
        e.step(1)
        advanceTimeBy(SwitcherEditor.STEPPER_DEBOUNCE_MS - 1)
        e.step(1)
        assertEquals(8, e.shown()!!.frozenS)
        advanceTimeBy(SwitcherEditor.STEPPER_DEBOUNCE_MS - 1)
        assertTrue(sent.isEmpty())
        settle()
        assertEquals(listOf(SwitcherChange.FrozenTime(8)), sent)
        assertEquals(8, confirmed.value!!.frozenS)
    }

    @Test
    fun `a failed save puts the saved value back and says so`() = runTest {
        val e = editor()
        answer = { SwitcherResult.Failure }
        e.step(-1)
        assertEquals(4, e.shown()!!.frozenS)
        settle()
        assertEquals(5, e.shown()!!.frozenS)
        assertEquals("Not saved. Check your connection and try again.", e.state.value.message)
        assertFalse(e.state.value.saving)
    }

    @Test
    fun `without a plan the saved place and frozen time come back with the reason`() = runTest {
        val e = editor()
        val why = "Not saved. This needs an active Cloud OBS plan. Check your plan on the website."
        answer = { SwitcherResult.NoPlan }
        e.pickPlace("remote")
        assertEquals("remote", e.shown()!!.place)
        settle()
        assertEquals(saved, e.shown())
        assertEquals(why, e.state.value.message)
        e.step(1)
        assertNull(e.state.value.message)
        settle()
        assertEquals(saved, e.shown())
        assertEquals(why, e.state.value.message)
    }

    @Test
    fun `a newer tap decides what shows, and saves keep their order`() = runTest {
        val e = editor()
        val gate = CompletableDeferred<Unit>()
        answer = { c ->
            if (c == SwitcherChange.Place("fixed")) gate.await()
            val s = confirmed.value!!
            SwitcherResult.Ok(if (c is SwitcherChange.Place) s.withPlace(c.id) else s)
        }
        e.pickPlace("fixed")
        runCurrent()
        assertTrue(e.state.value.saving)
        // Shown at once, saved only once the server says so.
        assertEquals("fixed", e.shown()!!.place)
        assertEquals("city", confirmed.value!!.place)
        e.pickPlace("remote")
        runCurrent()
        assertEquals("remote", e.shown()!!.place)
        gate.complete(Unit)
        settle()
        assertEquals(listOf(SwitcherChange.Place("fixed"), SwitcherChange.Place("remote")), sent)
        assertEquals("remote", e.shown()!!.place)
        assertFalse(e.state.value.saving)
    }

    @Test
    fun `a place tap drops a stepper change that has not gone out`() = runTest {
        val e = editor()
        e.step(1)
        e.pickPlace("move")
        settle()
        assertEquals(listOf(SwitcherChange.Place("move")), sent)
    }

    @Test
    fun `failure words`() {
        assertEquals("Not saved, too many changes. Wait a moment and try again.", SwitcherEditor.failureText(SwitcherResult.RateLimited))
        assertEquals("Not saved. The auto switcher is off on the website.", SwitcherEditor.failureText(SwitcherResult.Off))
    }
}
