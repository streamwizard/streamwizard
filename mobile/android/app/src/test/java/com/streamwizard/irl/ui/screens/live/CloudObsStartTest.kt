package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.CloudObsStartResult
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.net.CloudObsState.NONE
import com.streamwizard.irl.net.CloudObsState.OFF
import com.streamwizard.irl.net.CloudObsState.RUNNING
import com.streamwizard.irl.net.CloudObsState.STARTING
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CloudObsStartTest {

    @Test
    fun `the start watch keeps off quiet for the grace, then calls it failed`() {
        assertEquals(StartWatch.WATCHING, startWatch(OFF, 0))
        assertEquals(StartWatch.WATCHING, startWatch(OFF, CLOUD_OBS_START_GRACE_MS - 1))
        assertEquals(StartWatch.FAILED, startWatch(OFF, CLOUD_OBS_START_GRACE_MS))
        assertEquals(StartWatch.WATCHING, startWatch(STARTING, CLOUD_OBS_START_WATCH_MS - 1))
        assertEquals(StartWatch.DONE, startWatch(STARTING, CLOUD_OBS_START_WATCH_MS))
        assertEquals(StartWatch.DONE, startWatch(RUNNING, 0))
        assertEquals(StartWatch.DONE, startWatch(NONE, 0))
        // Back after a long time away: no false "didn't start".
        assertEquals(StartWatch.DONE, startWatch(OFF, CLOUD_OBS_START_WATCH_MS))
    }

    private var now = 0L
    private var answer: CloudObsStartResult = CloudObsStartResult.Accepted(STARTING)
    private var starts = 0
    /** Unconfined: start() runs to the end (or its first real suspension) before it returns. */
    private val scope = CoroutineScope(UnconfinedTestDispatcher())
    private fun control(state: CloudObsState = OFF, request: suspend () -> CloudObsStartResult = { starts++; answer }) =
        CloudObsControl({ null }, request, scope, { now }).also { it.onServer(state) }

    @Test
    fun `a start shows starting at once, through a lagging off, until running`() = runTest {
        val c = control()
        assertTrue(c.view.value.canStart)
        c.start()
        assertEquals(STARTING, c.view.value.state)
        assertFalse(c.view.value.canStart)
        now = 5_000
        c.onServer(OFF)
        assertEquals(STARTING, c.view.value.state)
        now = 40_000
        c.onServer(STARTING)
        assertEquals(STARTING, c.view.value.state)
        c.onServer(RUNNING)
        assertEquals(RUNNING, c.view.value.state)
        assertNull(c.view.value.error)
    }

    @Test
    fun `off after the grace is a failed start, and off may be started again`() = runTest {
        val c = control()
        c.start()
        now = CLOUD_OBS_START_GRACE_MS
        c.onServer(OFF)
        assertEquals(OFF, c.view.value.state)
        assertEquals(CLOUD_OBS_FAILED_ERROR, c.view.value.error)
        // The watch is over: a later off is just off.
        now += 60_000
        c.onServer(OFF)
        assertEquals(CLOUD_OBS_FAILED_ERROR, c.view.value.error)
        assertFalse(c.view.value.errorSeen)
        c.errorShown()
        assertTrue(c.view.value.errorSeen)
        assertTrue(c.view.value.canStart)
    }

    @Test
    fun `refused starts give a short error and keep off`() = runTest {
        answer = CloudObsStartResult.PlanRequired
        val c = control()
        c.start()
        assertEquals(OFF, c.view.value.state)
        assertEquals(CLOUD_OBS_PLAN_ERROR, c.view.value.error)
        assertFalse(c.view.value.busy)
        answer = CloudObsStartResult.Failed
        c.start()
        assertEquals(CLOUD_OBS_START_ERROR, c.view.value.error)
        answer = CloudObsStartResult.StreamKeyNotGranted
        c.start()
        assertEquals(CLOUD_OBS_KEY_ERROR, c.view.value.error)
        // A running state later settles the error.
        c.onServer(RUNNING)
        assertNull(c.view.value.error)
    }

    @Test
    fun `only off can be started`() = runTest {
        for (state in listOf(RUNNING, STARTING, NONE)) control(state).start()
        CloudObsControl({ null }, { starts++; answer }, scope).start() // unknown
        assertEquals(0, starts)
    }

    @Test
    fun `a cancelled start clears busy`() = runTest {
        val c = control(request = { awaitCancellation() })
        val job = c.start()!!
        assertTrue(c.view.value.busy)
        assertNull("a second tap does nothing", c.start())
        job.cancel()
        assertFalse(c.view.value.busy)
        assertTrue(c.view.value.canStart)
    }

    @Test
    fun `already running needs no watch`() = runTest {
        answer = CloudObsStartResult.Accepted(RUNNING)
        val c = control()
        c.start()
        assertEquals(RUNNING, c.view.value.state)
        now = 5_000
        c.onServer(OFF)
        assertEquals(OFF, c.view.value.state)
    }
}
