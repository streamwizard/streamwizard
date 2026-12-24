package com.streamwizard.irl.stream

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SW-876: the saved event log says at the next start whether the app went away during a stream. */
class EventLogCutOffTest {
    private val file = File(Files.createTempDirectory("eventlog").toFile(), EventLog.FILE_NAME)

    /** A new start of the app on the same file. */
    private fun start() = EventLog(file, io = Runnable::run)

    /** The lines the app writes while the stream goes through [phases]. */
    private fun EventLog.stream(vararg phases: StreamPhase) {
        val diff = StreamEventDiff(monotonicMs = { 0L })
        diff.next(StreamState())
        for (p in phases) diff.next(StreamState(phase = p)).forEach(::add)
    }

    @Test
    fun `an app that went away during a stream says so at the next start`() {
        val live = start()
        live.stream(StreamPhase.STARTING, StreamPhase.STREAMING)
        live.add("thermal: light")
        assertFalse("not while it runs", live.lastStreamCutOff.value)
        assertTrue(start().lastStreamCutOff.value)
    }

    @Test
    fun `a stream that was stopped, or never went live, says nothing`() {
        assertFalse("no log yet", start().lastStreamCutOff.value)
        start().stream(StreamPhase.STARTING, StreamPhase.STREAMING, StreamPhase.STOPPING, StreamPhase.IDLE)
        assertFalse(start().lastStreamCutOff.value)
        start().stream(StreamPhase.STARTING, StreamPhase.STREAMING, StreamPhase.STOPPING)
        assertFalse("closed while it was stopping", start().lastStreamCutOff.value)
        start().stream(StreamPhase.STARTING)
        assertFalse("closed before it was live", start().lastStreamCutOff.value)
    }

    @Test
    fun `it is said once`() {
        start().stream(StreamPhase.STARTING, StreamPhase.STREAMING)
        assertTrue(start().lastStreamCutOff.value)
        val seen = start()
        assertTrue("the start before did not show it", seen.lastStreamCutOff.value)
        seen.cutOffShown()
        seen.cutOffShown()
        assertTrue("it stays while the app is open", seen.lastStreamCutOff.value)
        assertEquals(1, seen.lines.value.count { it.endsWith(EventLogFormat.CUT_OFF) })
        assertFalse(start().lastStreamCutOff.value)
        seen.dismissCutOff()
        assertFalse(seen.lastStreamCutOff.value)
    }

    @Test
    fun `the next stream takes it away, and can be cut off itself`() {
        start().stream(StreamPhase.STARTING, StreamPhase.STREAMING)
        val next = start()
        next.cutOffShown()
        next.stream(StreamPhase.STARTING, StreamPhase.STREAMING)
        assertFalse(next.lastStreamCutOff.value)
        assertTrue(start().lastStreamCutOff.value)
    }

    @Test
    fun `a stream longer than the log is still known, and still said once`() {
        val live = start()
        live.stream(StreamPhase.STARTING, StreamPhase.STREAMING)
        repeat(3 * EventLogFormat.MAX_LINES) { live.add("cell: $it") }
        val next = start()
        assertTrue(next.lastStreamCutOff.value)
        next.cutOffShown()
        assertFalse(start().lastStreamCutOff.value)
    }
}
