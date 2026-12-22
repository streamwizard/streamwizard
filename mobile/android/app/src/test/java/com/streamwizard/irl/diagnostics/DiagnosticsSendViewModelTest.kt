package com.streamwizard.irl.diagnostics

import com.streamwizard.irl.net.DiagnosticsUploadResult
import kotlinx.coroutines.Dispatchers
import java.nio.file.Files
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** SWIRL-497: the confirm screen sends only on a tap, with fresh defaults every time it opens. */
class DiagnosticsSendViewModelTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun part(name: String, kind: DiagnosticsKind, on: Boolean = true) =
        DiagnosticsPart(name, kind, "title $name", "s", 1, defaultOn = on) { "x".reader() }

    private val parts = listOf(
        part("info.txt", DiagnosticsKind.INFO),
        part("event-log.txt", DiagnosticsKind.EVENT_LOG),
        part("applog-20261218-101500.txt", DiagnosticsKind.APP_LOG),
        part("applog-20261217-101500.txt", DiagnosticsKind.APP_LOG, on = false),
        part("location.txt", DiagnosticsKind.LOCATION, on = false),
        part("frame-trace.jsonl", DiagnosticsKind.FRAME_TRACE, on = false),
    )

    private val sent = mutableListOf<DiagnosticsBundle>()
    private var answer: DiagnosticsUploadResult = DiagnosticsUploadResult.Sent("SWD-7K3M-Q9XA")

    private val tmp = Files.createTempDirectory("upload").toFile()

    private fun vm(maxUploadBytes: Long = DiagnosticsBundleBuilder.MAX_UPLOAD_BYTES) =
        DiagnosticsSendViewModel({ parts }, DiagnosticsApp("1", "d", "a"), { sent += it; answer }, tmp, dispatcher, maxUploadBytes)

    @Test
    fun `opening never sends, and defaults come back every time`() {
        val first = vm()
        assertTrue(sent.isEmpty())
        val on = { v: DiagnosticsSendViewModel -> v.state.value.rows.filter { it.on }.map { it.part.name } }
        assertEquals(listOf("info.txt", "event-log.txt", "applog-20261218-101500.txt"), on(first))
        first.toggle("location.txt", true)
        first.toggle("frame-trace.jsonl", true)
        first.setNote("x".repeat(600))
        assertEquals(500, first.state.value.note.length)
        // Opened again: a new view model, Location and frame traces off again.
        val again = vm()
        assertEquals(listOf("info.txt", "event-log.txt", "applog-20261218-101500.txt"), on(again))
        assertEquals("", again.state.value.note)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `send uploads once with only the parts switched on`() {
        val v = vm()
        v.toggle("event-log.txt", false)
        v.send()
        assertEquals(1, sent.size)
        assertEquals(listOf("info.txt.gz", "applog-20261218-101500.txt.gz"), sent.single().files.map { it.first })
        assertFalse(sent.single().meta.includesLocation)
        assertEquals(DiagnosticsOutcome.Sent("SWD-7K3M-Q9XA"), v.state.value.outcome)
        // Sent: the button is gone, a second tap does nothing.
        v.send()
        assertEquals(1, sent.size)
    }

    @Test
    fun `a failed send does not send again by itself, Try again is a new tap`() {
        answer = DiagnosticsUploadResult.TooMany(retryAfterS = 1_800)
        val v = vm()
        v.send()
        assertEquals(1, sent.size)
        val failed = v.state.value.outcome as DiagnosticsOutcome.Failed
        assertTrue(failed.message, failed.message.contains("30 minutes"))
        assertFalse(v.state.value.sending)
        assertEquals(1, sent.size)
        answer = DiagnosticsUploadResult.Secret("applog-20261218-101500.txt.gz")
        v.send()
        assertEquals(2, sent.size)
        assertTrue((v.state.value.outcome as DiagnosticsOutcome.Failed).message.contains("title applog-20261218-101500.txt"))
    }

    @Test
    fun `nothing switched on - Send does nothing`() {
        val v = vm()
        for (r in v.state.value.rows) v.toggle(r.part.name, false)
        assertFalse(v.state.value.canSend)
        v.send()
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `after a failure nothing more is sent, however long it waits`() = runTest {
        val standard = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(standard)
        answer = DiagnosticsUploadResult.Failure
        val v = DiagnosticsSendViewModel({ parts }, DiagnosticsApp("1", "d", "a"), { sent += it; answer }, tmp, standard)
        advanceUntilIdle()
        v.send()
        advanceUntilIdle()
        assertTrue(v.state.value.outcome is DiagnosticsOutcome.Failed)
        advanceTimeBy(24 * 3_600_000L)
        advanceUntilIdle()
        assertEquals(1, sent.size)
        assertFalse("the temp files are gone after the send", tmp.exists() && tmp.listFiles()!!.isNotEmpty())
    }

    @Test
    fun `over the size cap is refused here, before any upload`() {
        val v = vm(maxUploadBytes = 10)
        v.send()
        assertTrue(sent.isEmpty())
        assertTrue((v.state.value.outcome as DiagnosticsOutcome.Failed).message.startsWith("Too big to send"))
        assertFalse(tmp.exists() && tmp.listFiles()!!.isNotEmpty())
    }

    @Test
    fun `a failed read shows a message instead of an empty list`() {
        val v = DiagnosticsSendViewModel({ error("disk") }, DiagnosticsApp("1", "d", "a"), { sent += it; answer }, tmp, dispatcher)
        assertTrue(v.state.value.rows.isEmpty())
        assertEquals("Could not read what can be sent. Go back and try again.", v.state.value.loadError)
        assertFalse(v.state.value.canSend)
    }
}
